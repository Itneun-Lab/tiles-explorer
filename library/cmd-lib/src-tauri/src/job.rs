//! A Windows Job Object per terminal tab, so closing a tab also ends the background programs its
//! shell started (ported from ai-explorer-web `src/daemon/session/processJob.ts`).
//!
//! Killing the shell only ends what is attached to the tab's console. A CLI can start programs
//! without that console: claude's background shells, a dev server started hidden, a detached
//! `npm run dev`. Those used to outlive the tab and keep memory, ports and file locks. Every
//! descendant of the shell inherits the job, so on close the job's member list is exactly what this
//! tab started, even when the parents in between have already exited.
//!
//! Only console programs are ended. A window program started from a tab (the browser claude opens to
//! log in, VS Code from `code .`) is something the user meant to keep, so it keeps running; for the
//! same reason the job has no kill-on-close. Programs that ask to leave the job may (BREAKAWAY_OK).

use std::path::Path;

/// `IMAGE_SUBSYSTEM_WINDOWS_CUI`: a console program.
const CONSOLE_SUBSYSTEM: u16 = 3;

/// The subsystem field of an executable's PE header (2 = window program, 3 = console program), or
/// `None` when the file cannot be read or is not an executable.
pub fn image_subsystem(path: &Path) -> Option<u16> {
    use std::io::Read;
    let mut head = [0u8; 1024];
    let n = std::fs::File::open(path).ok()?.read(&mut head).ok()?;
    let head = &head[..n];
    let u16_at = |at: usize| head.get(at..at + 2).map(|b| u16::from_le_bytes([b[0], b[1]]));
    let u32_at = |at: usize| head.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
    if u16_at(0)? != 0x5a4d { return None; } // "MZ"
    let pe = u32_at(0x3c)? as usize;
    if u32_at(pe)? != 0x4550 { return None; } // "PE\0\0"
    // Signature (4) + COFF header (20) → optional header, whose Subsystem field is at +68.
    u16_at(pe + 24 + 68)
}

#[cfg(windows)]
pub use imp::ProcessJob;

#[cfg(windows)]
mod imp {
    use super::{image_subsystem, CONSOLE_SUBSYSTEM};
    use std::path::PathBuf;
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicProcessIdList,
        JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_BREAKAWAY_OK,
    };
    use windows::Win32::System::Threading::{
        GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW, TerminateProcess,
        PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
    };

    /// How many member ids one query can return.
    const MAX_LISTED: usize = 1024;

    pub struct ProcessJob(HANDLE);

    // The handle is only used through thread-safe kernel calls.
    unsafe impl Send for ProcessJob {}
    unsafe impl Sync for ProcessJob {}

    impl ProcessJob {
        /// A new job holding `process` (a handle with PROCESS_SET_QUOTA and PROCESS_TERMINATE, such
        /// as the one CreateProcess returns). `None` when the job cannot be made or joined; the tab
        /// then works as before, without the cleanup.
        pub fn for_process(process: HANDLE) -> Option<Self> {
            unsafe {
                let job = Self(CreateJobObjectW(None, PCWSTR::null()).ok()?);
                let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_BREAKAWAY_OK;
                SetInformationJobObject(job.0, JobObjectExtendedLimitInformation,
                    &limits as *const _ as *const _, std::mem::size_of_val(&limits) as u32).ok()?;
                AssignProcessToJobObject(job.0, process).ok()?;
                Some(job)
            }
        }

        /// Ids of the processes in the job right now.
        pub fn members(&self) -> Vec<u32> {
            // JOBOBJECT_BASIC_PROCESS_ID_LIST: two u32 counts, then one ULONG_PTR per id.
            let mut list = vec![0usize; 1 + MAX_LISTED];
            let size = (list.len() * std::mem::size_of::<usize>()) as u32;
            if unsafe { QueryInformationJobObject(self.0, JobObjectBasicProcessIdList, list.as_mut_ptr() as *mut _, size, None) }.is_err() {
                return Vec::new();
            }
            let listed = ((list[0] as u64 >> 32) as usize).min(MAX_LISTED);
            list[1..=listed].iter().map(|&id| id as u32).collect()
        }

        /// Ends the console programs in the job; window programs and anything whose program file
        /// cannot be checked keep running. Returns how many were ended.
        pub fn end_console_members(&self) -> usize {
            let own = unsafe { GetCurrentProcessId() };
            let mut ended = 0;
            for id in self.members() {
                if id == own { continue; }
                let Ok(process) = (unsafe { OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, false, id) }) else { continue };
                if image_path(process).and_then(|path| image_subsystem(&path)) == Some(CONSOLE_SUBSYSTEM)
                    && unsafe { TerminateProcess(process, 1) }.is_ok() {
                    ended += 1;
                }
                unsafe { let _ = CloseHandle(process); }
            }
            ended
        }
    }

    impl Drop for ProcessJob {
        fn drop(&mut self) {
            // Members keep running; only the handle goes.
            unsafe { let _ = CloseHandle(self.0); }
        }
    }

    fn image_path(process: HANDLE) -> Option<PathBuf> {
        let mut buffer = vec![0u16; 1024];
        let mut size = buffer.len() as u32;
        unsafe { QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(buffer.as_mut_ptr()), &mut size) }.ok()?;
        Some(PathBuf::from(String::from_utf16_lossy(&buffer[..size as usize])))
    }
}

#[cfg(test)]
mod tests {
    use super::image_subsystem;
    use std::path::Path;

    #[test]
    #[cfg(windows)]
    fn console_and_window_programs_are_told_apart_by_their_header() {
        let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        assert_eq!(image_subsystem(&Path::new(&system).join(r"System32\cmd.exe")), Some(3));
        assert_eq!(image_subsystem(&Path::new(&system).join(r"System32\notepad.exe")), Some(2));
        assert_eq!(image_subsystem(Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml").as_path()), None);
        assert_eq!(image_subsystem(Path::new(r"Z:\no\such\program.exe")), None);
    }

    /// How long closing a tab takes with 20 programs in its job (the cleanup runs off the map lock).
    #[test]
    #[cfg(windows)]
    #[ignore = "benchmark: starts 20 hidden pings; run alone with --ignored --nocapture"]
    fn ending_twenty_members_is_quick() {
        use super::ProcessJob;
        use std::time::{Duration, Instant};
        use windows::Win32::Foundation::HANDLE;
        let mut child = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-Command", "1..20 | % { Start-Process ping.exe -ArgumentList '-n','60','127.0.0.1' -WindowStyle Hidden }; Start-Sleep 60"])
            .spawn().unwrap();
        use std::os::windows::io::AsRawHandle;
        let job = ProcessJob::for_process(HANDLE(child.as_raw_handle() as _)).expect("job");
        let until = Instant::now() + Duration::from_secs(30);
        while job.members().len() < 41 && Instant::now() < until { std::thread::sleep(Duration::from_millis(100)); }
        let members = job.members().len();
        let started = Instant::now();
        let ended = job.end_console_members();
        println!("members={members} ended={ended} in {:?}", started.elapsed());
        let _ = child.kill();
        assert!(ended >= 20);
    }

    /// A program started hidden from the shell is not attached to the tab's console, so ending the
    /// shell leaves it running; ending the job's console members stops it.
    #[test]
    #[cfg(windows)]
    #[ignore = "starts a hidden ping for a few seconds; run with --ignored"]
    fn closing_a_tab_ends_a_detached_console_program_it_started() {
        use super::ProcessJob;
        use portable_pty::{native_pty_system, CommandBuilder, PtySize};
        use std::io::Read;
        use std::time::{Duration, Instant};
        use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT};
        use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};

        let pair = native_pty_system().openpty(PtySize { rows: 24, cols: 100, pixel_width: 0, pixel_height: 0 }).unwrap();
        // The shell stays open (Start-Sleep) like a tab's shell does.
        let mut cmd = CommandBuilder::new("powershell.exe");
        cmd.args(["-NoProfile", "-Command", "$p=Start-Process ping.exe -ArgumentList '-n','60','127.0.0.1' -WindowStyle Hidden -PassThru; 'PING='+$p.Id+';'; Start-Sleep 60"]);
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        let job = ProcessJob::for_process(HANDLE(child.as_raw_handle().unwrap() as _)).expect("job");
        let mut reader = pair.master.try_clone_reader().unwrap();
        let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
        std::thread::spawn(move || { let mut b = [0u8; 4096]; while let Ok(n) = reader.read(&mut b) { if n == 0 || tx.send(b[..n].to_vec()).is_err() { break; } } });
        let mut out = String::new();
        let until = Instant::now() + Duration::from_secs(20);
        let ping = loop {
            if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(100)) { out.push_str(&String::from_utf8_lossy(&chunk)); }
            if let Some(id) = out.split("PING=").nth(1).and_then(|rest| rest.chars().take_while(char::is_ascii_digit).collect::<String>().parse::<u32>().ok()) {
                if out.split("PING=").nth(1).is_some_and(|rest| rest.trim_start_matches(|c: char| c.is_ascii_digit()).len() > 0) { break id; }
            }
            assert!(Instant::now() < until, "no ping id in: {out}");
        };
        assert!(job.members().contains(&ping), "the hidden program is in the tab's job");
        let watch = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, ping) }.unwrap();
        // Ending the shell (what closing a tab did before) leaves the hidden program running.
        child.kill().unwrap();
        drop(pair.master);
        assert_eq!(unsafe { WaitForSingleObject(watch, 1500) }, WAIT_TIMEOUT, "still running after the shell ended");
        assert!(job.end_console_members() >= 1);
        assert_eq!(unsafe { WaitForSingleObject(watch, 5000) }, WAIT_OBJECT_0, "ended with the tab");
        unsafe { let _ = CloseHandle(watch); }
    }
}
