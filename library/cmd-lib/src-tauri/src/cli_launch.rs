//! Starting a terminal tab's shell and AI CLI by full path (ported from ai-explorer-web `cba29cd`,
//! `b62522f`, `4e6f2b4`).
//!
//! cmd.exe looks for a bare command name in its current folder before PATH, and a tab's current folder
//! is the user's project, which may be a downloaded repository: a `chcp.bat` or `claude.cmd` in it would
//! run in place of the real one (the same goes for `where.exe`, which also looks in its own folder
//! first). So nothing a tab starts is named bare:
//!
//!  - the shell (`cmd.exe`, `powershell.exe`) is started from System32 ([`trusted_shell`]);
//!  - `chcp` is written as `%SystemRoot%\System32\chcp.com` by the frontend (`resolveShell`);
//!  - a CLI is written as `%TILES_CLI_<NAME>%` by the frontend, and [`tab_command`] puts the CLI's full
//!    path, found on PATH the way cmd.exe walks it minus the current folder, into that variable.
//!
//! Why a variable and not the path in the `/k` line: portable-pty 0.8 quotes every argument on its own
//! and turns each inner `"` into `\"`, which cmd.exe does not understand, so a quoted path (one with a
//! space, such as `C:\Program Files\...`) cannot be written into the line. cmd.exe expands `%VAR%` before
//! it parses the line, so the variable holds the quoted path and the line has no quote of its own.

use portable_pty::CommandBuilder;
use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// Start of the variable names the frontend writes for a CLI (`%TILES_CLI_CODEX%`).
pub(crate) const CLI_ENV_PREFIX: &str = "TILES_CLI_";
/// Past this the PATH walk gives up (a PATH entry on a dead network share can stall a check for
/// minutes) and the answer is "unsure".
pub(crate) const LOOKUP_TIMEOUT: Duration = Duration::from_secs(3);
/// cmd.exe leaves the current folder out of its program search while this variable exists (any value;
/// measured, see the ConPTY tests). Set on a tab whose CLI had to be written as a bare name.
const NO_CURRENT_FOLDER: &str = "NoDefaultCurrentDirectoryInExePath";
const DEFAULT_PATHEXT: &str = ".COM;.EXE;.BAT;.CMD";

// ─── System folders ────────────────────────────────────────────────────────

/// The Windows folder. `SystemRoot` is empty or relative only in a broken environment; a relative
/// value would turn the "full path" back into a lookup against the current folder.
pub(crate) fn system_root() -> PathBuf {
    std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .filter(|root| root.is_absolute())
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
}

pub(crate) fn system32(file: &str) -> PathBuf {
    system_root().join("System32").join(file)
}

/// Windows PowerShell 5.1, which every supported Windows has.
pub(crate) fn windows_powershell() -> PathBuf {
    system_root().join(r"System32\WindowsPowerShell\v1.0\powershell.exe")
}

/// `cmd.exe` and `powershell.exe` by name become their System32 files; anything else is left as given.
pub(crate) fn trusted_shell(shell: &str) -> String {
    let path = match shell.to_ascii_lowercase().as_str() {
        "cmd" | "cmd.exe" => system32("cmd.exe"),
        "powershell" | "powershell.exe" => windows_powershell(),
        _ => return shell.to_string(),
    };
    path.to_string_lossy().into_owned()
}

// ─── Finding a CLI on PATH ─────────────────────────────────────────────────

/// A command the lookup handles: a plain program name.
fn is_bare_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

#[derive(Debug, PartialEq)]
pub(crate) enum Lookup {
    /// The first file cmd.exe would run for the name.
    Found(PathBuf),
    /// Every PATH entry was checked and none has it.
    Missing,
    /// Too slow, or an entry could not be told apart: cmd.exe might still find something.
    Unknown,
}

/// The files cmd.exe would try for `name`, in its order and without the current folder: each PATH
/// folder in turn, and in each the name as written when it already ends in a runnable extension, then
/// the name plus each PATHEXT extension. Entries that are not absolute (`.\bin`, `bin`, `\bin`) are
/// resolved against the current folder, so they are left out.
pub(crate) fn candidate_paths(name: &str, path: &OsStr, pathext: Option<&OsStr>) -> Vec<PathBuf> {
    let pathext = pathext.map(|value| value.to_string_lossy().into_owned()).filter(|value| !value.is_empty());
    let exts: Vec<String> = pathext
        .as_deref()
        .unwrap_or(DEFAULT_PATHEXT)
        .split(';')
        .filter(|ext| ext.len() > 1 && ext.starts_with('.') && ext[1..].chars().all(|c| c.is_ascii_alphanumeric()))
        .map(str::to_string)
        .collect();
    let lower = name.to_ascii_lowercase();
    let has_ext = exts.iter().any(|ext| lower.ends_with(&ext.to_ascii_lowercase()));
    let mut out = Vec::new();
    for dir in std::env::split_paths(path) {
        let Some(text) = dir.to_str() else { continue };
        let dir = PathBuf::from(text.trim());
        if !dir.is_absolute() { continue; }
        if has_ext { out.push(dir.join(name)); }
        for ext in &exts { out.push(dir.join(format!("{name}{ext}"))); }
    }
    out
}

/// true: a file. false: nothing runnable there. None: cannot tell.
fn real_is_file(path: &Path) -> Option<bool> {
    use std::io::ErrorKind;
    match std::fs::metadata(path) {
        Ok(meta) => Some(meta.is_file()),
        Err(error) if error.kind() == ErrorKind::NotFound => Some(false),
        // metadata cannot open an app execution alias (WindowsApps\x.exe) or a file it may not read, but
        // cmd.exe still takes whatever is there: something that is not a folder is the one.
        Err(_) => match std::fs::symlink_metadata(path) {
            Ok(meta) => Some(!meta.is_dir()),
            Err(error) if error.kind() == ErrorKind::NotFound => Some(false),
            Err(_) => None,
        },
    }
}

/// The first of [`candidate_paths`] that is a file. An entry that cannot be read (a disconnected drive,
/// a share that is down) is skipped and the walk goes on - cmd.exe cannot run anything from there
/// either - but then "nothing found" is "unsure", not "missing". Past `deadline` no further check
/// starts, so a walk its caller stopped waiting for ends at the check that is stuck.
fn walk(name: &str, path: &OsStr, pathext: Option<&OsStr>, deadline: Instant, is_file: &dyn Fn(&Path) -> Option<bool>) -> Lookup {
    let mut unsure = false;
    for candidate in candidate_paths(name, path, pathext) {
        if Instant::now() > deadline { return Lookup::Unknown; }
        match is_file(&candidate) {
            Some(true) => return Lookup::Found(candidate),
            Some(false) => {}
            None => unsure = true,
        }
    }
    if unsure { Lookup::Unknown } else { Lookup::Missing }
}

/// [`walk`] on a thread of its own, given up on after `timeout` (a PATH entry on a dead network share
/// would otherwise freeze the tab start).
pub(crate) fn locate(name: &str, path: Option<OsString>, pathext: Option<OsString>, timeout: Duration) -> Lookup {
    let Some(path) = path else { return Lookup::Unknown };
    if !is_bare_name(name) { return Lookup::Unknown; }
    let name = name.to_string();
    let (tx, rx) = std::sync::mpsc::channel();
    let deadline = Instant::now() + timeout;
    let spawned = std::thread::Builder::new().name("cli-lookup".into()).spawn(move || {
        let _ = tx.send(walk(&name, &path, pathext.as_deref(), deadline, &real_is_file));
    });
    if spawned.is_err() { return Lookup::Unknown; }
    rx.recv_timeout(timeout).unwrap_or(Lookup::Unknown)
}

/// What cmd.exe still acts on inside the double quotes the value is wrapped in: `"` ends them, and `!`
/// expands when the user turned delayed expansion on. A path holding either is left to the bare name.
/// `%` and `^` are fine: cmd.exe expands a variable once and does not read the value again, and a caret
/// inside quotes is a plain character; `&`, `|`, `<`, `>`, `(`, `)` and spaces are safe inside the
/// quotes too (all measured with a folder named `Real Bin 100%PATH% ^ (x86) & ...`).
fn quotable(path: &Path) -> bool {
    path.to_str().is_some_and(|text| !text.chars().any(|c| matches!(c, '"' | '!') || c.is_control()))
}

/// A batch file: npm's shims (`codex.cmd`, `claude.cmd`) start `node` and other programs by bare name.
fn is_batch(path: &Path) -> bool {
    path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"))
}

/// What `%TILES_CLI_<NAME>%` expands to, and whether the tab then needs [`NO_CURRENT_FOLDER`]: when the
/// value is the bare name (cmd.exe would also look for it in the current folder), or a batch file
/// (whose own bare names, such as `node` in npm's shims, cmd.exe would look for there too).
fn env_value(name: &str, found: &Lookup) -> (OsString, bool) {
    let quoted = |path: &Path| {
        let mut value = OsString::from("\"");
        value.push(path);
        value.push("\"");
        value
    };
    match found {
        Lookup::Found(path) if quotable(path) => (quoted(path), is_batch(path)),
        // Not on PATH at all: a name no folder was asked about, so cmd.exe reports it as not found
        // instead of running a same-named file from the project folder.
        Lookup::Missing => {
            let path = system32(name);
            let plain = path.to_str().is_some_and(|text| text.chars().all(|c| c.is_alphanumeric() || matches!(c, '\\' | ':' | '.' | '_' | '-')));
            (if plain { path.into_os_string() } else { quoted(&path) }, false)
        }
        // Could not be told (slow or unreadable PATH, no PATH, odd characters in the path): the bare name.
        _ => (OsString::from(name), true),
    }
}

/// The variables the frontend's line asks for: `%TILES_CLI_CODEX%` → (`TILES_CLI_CODEX`, `codex`).
pub(crate) fn placeholders(args: &[String]) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for arg in args {
        let mut rest = arg.as_str();
        while let Some(at) = rest.find(&format!("%{CLI_ENV_PREFIX}")) {
            let after = &rest[at + 1..];
            let len = after.find('%').unwrap_or(0);
            let var = &after[..len];
            if len > CLI_ENV_PREFIX.len() && var.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_') {
                if !out.iter().any(|(known, _)| known == var) {
                    out.push((var.to_string(), var[CLI_ENV_PREFIX.len()..].to_ascii_lowercase()));
                }
                rest = &after[len + 1..];
            } else {
                rest = after;
            }
        }
    }
    out
}

// ─── The tab's command ─────────────────────────────────────────────────────

/// The command `pty_create` starts: the shell from System32, the working folder, the terminal type, and
/// the CLI variables its line refers to. `lookup_path` is the PATH to look the CLI up on (None: the
/// PATH the tab itself gets). Blocking (reads the registry, walks PATH): call it off the async threads.
pub(crate) fn tab_command(shell: Option<&str>, args: Option<Vec<String>>, cwd: PathBuf, lookup_path: Option<OsString>) -> (CommandBuilder, String) {
    tab_command_with(shell, args, cwd, lookup_path, &|name, path, pathext| locate(name, path, pathext, LOOKUP_TIMEOUT))
}

/// [`tab_command`] with the lookup given (tests answer for it).
pub(crate) fn tab_command_with(
    shell: Option<&str>, args: Option<Vec<String>>, cwd: PathBuf, lookup_path: Option<OsString>,
    find: &dyn Fn(&str, Option<OsString>, Option<OsString>) -> Lookup,
) -> (CommandBuilder, String) {
    let shell_bin = trusted_shell(shell.unwrap_or("cmd.exe"));
    let args = args.unwrap_or_default();
    let mut cmd = CommandBuilder::new(&shell_bin);
    for arg in &args { cmd.arg(arg); }
    cmd.cwd(cwd);
    // Programs choose their colours by these (ai-explorer-web PtyManager); ConPTY itself sets neither.
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    let wanted = placeholders(&args);
    if !wanted.is_empty() {
        let path = lookup_path.or_else(|| cmd.get_env("PATH").map(|path| path.to_owned()));
        let pathext = cmd.get_env("PATHEXT").map(|ext| ext.to_owned());
        let mut skip_current = false;
        for (var, name) in wanted {
            let (value, needs) = env_value(&name, &find(&name, path.clone(), pathext.clone()));
            skip_current |= needs;
            cmd.env(var, value);
        }
        // A CLI written as a bare name, or a batch file such as npm's `codex.cmd` (which starts `node` by
        // name), would run a same-named file from the project folder. Not for every AI tab: a CLI that
        // is an .exe by full path starts nothing by name, and the variable would otherwise also reach the
        // shell that stays after the CLI and the programs the CLI starts. With it, a program in the
        // project folder has to be typed as `.\name` in that tab.
        if skip_current { cmd.env(NO_CURRENT_FOLDER, "1"); }
    }
    (cmd, shell_bin)
}

// ─── Install check ─────────────────────────────────────────────────────────

/// Whether each name is a program on PATH, by the same walk the tab start uses ([`locate`]: without the
/// current folder, so "installed" is what a tab would actually run). Some(true) found, Some(false)
/// missing (also any name that is not a plain program name), None unsure: the walk was too slow or an
/// entry could not be read. The names are checked side by side against one time limit.
pub(crate) fn installed(names: &[String], path: Option<OsString>, pathext: Option<OsString>, timeout: Duration) -> HashMap<String, Option<bool>> {
    let answer = |name: &str| -> Option<bool> {
        if !is_bare_name(name) { return Some(false); }
        match locate(name, path.clone(), pathext.clone(), timeout) {
            Lookup::Found(_) => Some(true),
            Lookup::Missing => Some(false),
            Lookup::Unknown => None,
        }
    };
    std::thread::scope(|scope| {
        let workers: Vec<_> = names.iter().map(|name| (name, scope.spawn(|| answer(name)))).collect();
        workers.into_iter().map(|(name, worker)| (name.clone(), worker.join().unwrap_or(None))).collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn join(dirs: &[&str]) -> OsString {
        std::env::join_paths(dirs).unwrap()
    }

    #[test]
    fn the_shells_come_from_system32_and_other_programs_are_left_alone() {
        let cmd = trusted_shell("cmd.exe");
        assert!(cmd.to_ascii_lowercase().ends_with(r"\system32\cmd.exe"), "{cmd}");
        assert!(Path::new(&cmd).is_absolute(), "{cmd}");
        assert_eq!(trusted_shell("CMD"), cmd);
        let ps = trusted_shell("PowerShell.exe");
        assert!(ps.to_ascii_lowercase().ends_with(r"\system32\windowspowershell\v1.0\powershell.exe"), "{ps}");
        assert_eq!(trusted_shell(r"C:\Tools\pwsh.exe"), r"C:\Tools\pwsh.exe");
        assert_eq!(trusted_shell("pwsh.exe"), "pwsh.exe");
    }

    #[test]
    fn candidates_follow_cmd_exe_order_and_skip_the_current_folder() {
        let path = join(&[r"C:\one", r"relative\bin", r".\dot", r"\rooted", r"C:rel", r"D:\two"]);
        let got: Vec<String> = candidate_paths("claude", &path, Some(OsStr::new(".EXE;.CMD"))).iter().map(|p| p.to_string_lossy().into_owned()).collect();
        assert_eq!(got, [r"C:\one\claude.EXE", r"C:\one\claude.CMD", r"D:\two\claude.EXE", r"D:\two\claude.CMD"]);
        // A name that already has a runnable extension is also tried as written, first.
        let got: Vec<String> = candidate_paths("claude.cmd", &join(&[r"C:\one"]), Some(OsStr::new(".EXE;.CMD"))).iter().map(|p| p.to_string_lossy().into_owned()).collect();
        assert_eq!(got, [r"C:\one\claude.cmd", r"C:\one\claude.cmd.EXE", r"C:\one\claude.cmd.CMD"]);
        // No PATHEXT: cmd.exe's default list. A junk entry (space inside) is skipped, not trimmed.
        let got = candidate_paths("x", &join(&[r"C:\a"]), Some(OsStr::new(".EXE ;.CMD;bat;;.")));
        assert_eq!(got, [PathBuf::from(r"C:\a\x.CMD")]);
        assert_eq!(candidate_paths("x", &join(&[r"C:\a"]), None).len(), 4);
        // Quotes around an entry, spaces around it.
        let got = candidate_paths("x", OsStr::new(r#""C:\Program Files\a";  C:\b "#), Some(OsStr::new(".EXE")));
        assert_eq!(got, [PathBuf::from(r"C:\Program Files\a\x.EXE"), PathBuf::from(r"C:\b\x.EXE")]);
        // UNC entries are absolute.
        let got = candidate_paths("x", OsStr::new(r"\\server\share\bin"), Some(OsStr::new(".EXE")));
        assert_eq!(got.len(), 1);
    }

    #[test]
    fn the_walk_reports_found_missing_and_unsure() {
        let path = join(&[r"C:\one", r"D:\two", r"E:\three"]);
        let ext = Some(OsStr::new(".EXE;.CMD"));
        let far = Instant::now() + Duration::from_secs(60);
        let found = walk("tool", &path, ext, far, &|p| Some(p == Path::new(r"D:\two\tool.CMD")));
        assert_eq!(found, Lookup::Found(PathBuf::from(r"D:\two\tool.CMD")));
        assert_eq!(walk("tool", &path, ext, far, &|_| Some(false)), Lookup::Missing);
        // An entry that cannot be read (disconnected drive) is skipped: what is found after it counts,
        // and with nothing found the answer is "unsure", not "missing".
        let unreadable_first = |p: &Path| if p.starts_with(r"C:\one") { None } else { Some(p == Path::new(r"E:\three\tool.EXE")) };
        assert_eq!(walk("tool", &path, ext, far, &unreadable_first), Lookup::Found(PathBuf::from(r"E:\three\tool.EXE")));
        let nothing_but_unreadable = |p: &Path| if p.starts_with(r"D:\two") { None } else { Some(false) };
        assert_eq!(walk("tool", &path, ext, far, &nothing_but_unreadable), Lookup::Unknown);
        // Past the deadline no further check starts.
        let calls = std::cell::Cell::new(0);
        let late = walk("tool", &path, ext, Instant::now() - Duration::from_secs(1), &|_| { calls.set(calls.get() + 1); Some(false) });
        assert_eq!((late, calls.get()), (Lookup::Unknown, 0));
    }

    #[test]
    fn a_walk_stuck_on_a_slow_entry_is_given_up_on() {
        // A PATH of nothing but a folder that does not exist: answered at once, not after the timeout.
        let path = join(&[r"C:\no-such-folder-for-cli-launch-test"]);
        let started = Instant::now();
        assert_eq!(locate("tool", Some(path), None, Duration::from_secs(3)), Lookup::Missing);
        assert!(started.elapsed() < Duration::from_secs(3));
        assert_eq!(locate("tool", None, None, Duration::from_secs(3)), Lookup::Unknown, "no PATH to walk");
        assert_eq!(locate("dir\\tool", Some(join(&[r"C:\a"])), None, Duration::from_secs(3)), Lookup::Unknown, "not a plain name");
    }

    #[test]
    fn the_variable_holds_the_quoted_full_path_or_a_name_that_cannot_hit_the_project_folder() {
        let value = |name: &str, found: Lookup| env_value(name, &found);
        let space = PathBuf::from(r"C:\Program Files (x86)\a & b\codex.cmd");
        assert_eq!(value("codex", Lookup::Found(space)), (OsString::from(r#""C:\Program Files (x86)\a & b\codex.cmd""#), true));
        // Inside the quotes and not read again by cmd.exe, so these stay full paths.
        let odd = PathBuf::from(r"C:\100%PATH%\a^b\claude.exe");
        assert_eq!(value("claude", Lookup::Found(odd)), (OsString::from(r#""C:\100%PATH%\a^b\claude.exe""#), false));
        // Cannot be quoted safely, or not told: the bare name, which the tab must protect.
        for odd in [r"C:\wow!\claude.exe", "C:\\a\"b\\claude.exe"] {
            assert_eq!(value("claude", Lookup::Found(PathBuf::from(odd))), (OsString::from("claude"), true), "{odd}");
        }
        assert_eq!(value("agy", Lookup::Unknown), (OsString::from("agy"), true));
        // Not on PATH: a path with a folder in it, which cmd.exe never looks for in the current folder.
        let (missing, bare) = value("agy", Lookup::Missing);
        let missing = missing.to_string_lossy().into_owned();
        assert!(!bare && missing.to_ascii_lowercase().ends_with(r"\system32\agy") && Path::new(&missing).is_absolute(), "{missing}");
    }

    #[test]
    fn only_the_cli_variables_in_a_line_are_looked_up() {
        let line = |text: &str| vec!["/k".to_string(), text.to_string()];
        let one = line(r"%SystemRoot%\System32\chcp.com 65001 >nul & (%TILES_CLI_CODEX% resume --last || %TILES_CLI_CODEX%)");
        assert_eq!(placeholders(&one), [("TILES_CLI_CODEX".to_string(), "codex".to_string())]);
        let two = line("%TILES_CLI_AGY% & %TILES_CLI_CLAUDE%");
        assert_eq!(placeholders(&two).len(), 2);
        assert!(placeholders(&line("chcp 65001 >nul && codex")).is_empty());
        assert!(placeholders(&line("%TILES_CLI_%")).is_empty());
        assert!(placeholders(&line("%TILES_CLI_a b% %TILES_CLI_")).is_empty());
        assert!(placeholders(&line("%PATH% %TILES_CLIX%")).is_empty());
    }

    /// The value tab_command itself set (the environment the tests run in may already have the variable).
    fn set_by_tab_command(cmd: &CommandBuilder, name: &str) -> Option<String> {
        cmd.iter_extra_env_as_str().find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.to_string())
    }

    #[test]
    fn the_tab_command_gets_the_terminal_type_and_the_cli_by_full_path() {
        let (cmd, shell) = tab_command(None, Some(vec!["/k".into(), "%TILES_CLI_CODEX% --no-daemon".into()]), std::env::temp_dir(), Some(join(&[r"C:\no-such-folder-for-cli-launch-test"])));
        assert!(shell.to_ascii_lowercase().ends_with(r"\system32\cmd.exe"), "{shell}");
        assert_eq!(cmd.get_env("TERM"), Some(OsStr::new("xterm-256color")));
        assert_eq!(cmd.get_env("COLORTERM"), Some(OsStr::new("truecolor")));
        let value = cmd.get_env("TILES_CLI_CODEX").expect("variable").to_string_lossy().to_ascii_lowercase();
        assert!(value.ends_with(r"\system32\codex") && Path::new(&value).is_absolute(), "not on that PATH: {value}");
        assert_eq!(set_by_tab_command(&cmd, NO_CURRENT_FOLDER), None, "a CLI with a full path needs no protection");
        // A line with no CLI looks nothing up and sets no variable.
        let (cmd, _) = tab_command(Some("powershell.exe"), Some(vec!["-NoExit".into()]), std::env::temp_dir(), None);
        assert!(cmd.get_env("TILES_CLI_CODEX").is_none());
        assert_eq!(set_by_tab_command(&cmd, NO_CURRENT_FOLDER), None, "a plain shell tab keeps the user's habits");
    }

    #[test]
    fn a_cli_that_has_to_be_a_bare_name_makes_the_tab_skip_the_current_folder() {
        let line = || Some(vec!["/k".to_string(), "%TILES_CLI_CODEX% --no-daemon".to_string()]);
        let one = Some("1".to_string());
        let unsure = |_: &str, _: Option<OsString>, _: Option<OsString>| Lookup::Unknown;
        let (cmd, _) = tab_command_with(None, line(), std::env::temp_dir(), None, &unsure);
        assert_eq!(cmd.get_env("TILES_CLI_CODEX"), Some(OsStr::new("codex")));
        assert_eq!(set_by_tab_command(&cmd, NO_CURRENT_FOLDER), one);
        // Found at a path that cannot go into the quotes: the same.
        let odd = |_: &str, _: Option<OsString>, _: Option<OsString>| Lookup::Found(PathBuf::from(r"C:\bang!\codex.cmd"));
        let (cmd, _) = tab_command_with(None, line(), std::env::temp_dir(), None, &odd);
        assert_eq!(set_by_tab_command(&cmd, NO_CURRENT_FOLDER), one);
        // A batch file by full path: it starts `node` by name, so the same.
        let shim = |_: &str, _: Option<OsString>, _: Option<OsString>| Lookup::Found(PathBuf::from(r"C:\bin\codex.CMD"));
        assert_eq!(set_by_tab_command(&tab_command_with(None, line(), std::env::temp_dir(), None, &shim).0, NO_CURRENT_FOLDER), one);
        // A program by full path, or known to be missing: nothing started by name, no variable.
        let found = |_: &str, _: Option<OsString>, _: Option<OsString>| Lookup::Found(PathBuf::from(r"C:\bin\codex.exe"));
        assert_eq!(set_by_tab_command(&tab_command_with(None, line(), std::env::temp_dir(), None, &found).0, NO_CURRENT_FOLDER), None);
        let missing = |_: &str, _: Option<OsString>, _: Option<OsString>| Lookup::Missing;
        assert_eq!(set_by_tab_command(&tab_command_with(None, line(), std::env::temp_dir(), None, &missing).0, NO_CURRENT_FOLDER), None);
    }

    #[test]
    fn the_install_check_uses_the_tab_s_walk_side_by_side() {
        let dir = std::env::temp_dir().join(format!("tiles-installed-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("found.cmd"), "@exit /b 0\r\n").unwrap();
        let names: Vec<String> = ["found", "absent", "bad name", "x/y"].iter().map(|n| n.to_string()).collect();
        let started = Instant::now();
        let answers = installed(&names, Some(join(&[dir.to_str().unwrap()])), Some(OsString::from(".CMD")), Duration::from_secs(3));
        assert_eq!(answers["found"], Some(true));
        assert_eq!(answers["absent"], Some(false));
        assert_eq!(answers["bad name"], Some(false), "not a plain name");
        assert_eq!(answers["x/y"], Some(false));
        assert!(started.elapsed() < Duration::from_secs(3));
        // No PATH to walk: unsure, not "installed" and not "missing".
        assert_eq!(installed(&["found".to_string()], None, None, Duration::from_secs(3))["found"], None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The walk agrees with where.exe on this machine's PATH, for whichever of these programs are
    /// installed. where.exe (run in the temp folder, where nothing is planted) also lists a file with no
    /// extension (npm's `claude` shell script, next to `claude.cmd`), which cmd.exe never runs, so the
    /// walk's answer only has to be one of its lines, in the first folder.
    #[test]
    #[cfg(windows)]
    #[ignore = "depends on what is installed; run with --ignored --nocapture"]
    fn the_walk_finds_what_where_exe_finds() {
        let (probe, _) = tab_command(Some("cmd.exe"), None, std::env::temp_dir(), None);
        let path = probe.get_env("PATH").map(|path| path.to_owned());
        let pathext = probe.get_env("PATHEXT").map(|ext| ext.to_owned());
        let mut compared = 0;
        for name in ["claude", "codex", "agy", "npm", "node", "git", "where", "chcp"] {
            let output = std::process::Command::new(system32("where.exe"))
                .arg(name).env("PATH", path.clone().unwrap()).current_dir(std::env::temp_dir())
                .stderr(std::process::Stdio::null()).output().unwrap();
            let listed: Vec<String> = String::from_utf8_lossy(&output.stdout).lines().map(|line| line.to_lowercase()).collect();
            let found = locate(name, path.clone(), pathext.clone(), LOOKUP_TIMEOUT);
            println!("{name}: where.exe {listed:?} / walk {found:?}");
            match found {
                Lookup::Found(found) => {
                    let found = found.to_string_lossy().to_lowercase();
                    assert!(listed.contains(&found), "{name}: {found} is not listed by where.exe");
                    let folder = |file: &str| Path::new(file).parent().map(|folder| folder.to_path_buf());
                    assert_eq!(folder(&found), folder(&listed[0]), "{name}: another folder than where.exe's first");
                    compared += 1;
                }
                Lookup::Missing => assert!(listed.is_empty(), "{name}: where.exe lists {listed:?} but the walk found nothing"),
                Lookup::Unknown => panic!("{name}: the walk could not tell"),
            }
        }
        assert!(compared >= 2);
    }
}

/// The tab as `pty_create` starts it, in a real ConPTY, with a downloaded-project folder holding files
/// named like the programs the line starts.
#[cfg(test)]
#[cfg(windows)]
mod conpty_tests {
    use super::*;
    use portable_pty::{native_pty_system, Child, MasterPty, PtySize};
    use std::io::{Read, Write};
    use std::sync::{Arc, Mutex};

    struct Tab {
        child: Box<dyn Child + Send + Sync>,
        output: Arc<Mutex<String>>,
        writer: Box<dyn Write + Send>,
        _master: Box<dyn MasterPty + Send>,
    }

    impl Tab {
        fn start(cmd: CommandBuilder) -> Tab {
            let pair = native_pty_system().openpty(PtySize { rows: 24, cols: 120, pixel_width: 0, pixel_height: 0 }).unwrap();
            let child = pair.slave.spawn_command(cmd).unwrap();
            drop(pair.slave);
            let mut reader = pair.master.try_clone_reader().unwrap();
            let output = Arc::new(Mutex::new(String::new()));
            let sink = output.clone();
            std::thread::spawn(move || {
                let mut buf = [0u8; 4096];
                while let Ok(n) = reader.read(&mut buf) {
                    if n == 0 { break; }
                    sink.lock().unwrap().push_str(&String::from_utf8_lossy(&buf[..n]));
                }
            });
            let writer = pair.master.take_writer().unwrap();
            Tab { child, output, writer, _master: pair.master }
        }
        fn output(&self) -> String { self.output.lock().unwrap().clone() }
    }

    impl Drop for Tab {
        fn drop(&mut self) { let _ = self.child.kill(); }
    }

    fn until(seconds: u64, done: impl Fn() -> bool) -> bool {
        let end = Instant::now() + Duration::from_secs(seconds);
        while Instant::now() < end {
            if done() { return true; }
            std::thread::sleep(Duration::from_millis(50));
        }
        done()
    }

    fn write_file(path: &Path, text: &str) {
        std::fs::write(path, text).unwrap();
    }

    struct Fixture {
        root: PathBuf,
        project: PathBuf,
        bin: PathBuf,
    }

    /// A project folder with a planted chcp.bat and tlprobe.cmd (each writes a marker file next to
    /// itself), and a folder on "PATH" with the real tlprobe.cmd. Both folder names have what a path
    /// can hold that cmd.exe acts on: a space, `&`, `( )`, `%`, `^`, Hangul.
    fn fixture(name: &str) -> Fixture {
        // Set when this runs inside Claude Code's shell; the user's desktop session does not have it,
        // and with it cmd.exe never looks in the current folder, which hides what is tested.
        std::env::remove_var(NO_CURRENT_FOLDER);
        let root = std::env::temp_dir().join(format!("tiles-cli-launch-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let project = root.join("project (x86) & 한글");
        let bin = root.join("Real Bin 100%PATH% ^ (x86) & 한글");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(&bin).unwrap();
        write_file(&project.join("chcp.bat"), "@>>\"%~dp0planted-chcp.txt\" echo ran\r\n");
        write_file(&project.join("tlprobe.cmd"), "@>>\"%~dp0planted-cli.txt\" echo ran\r\n");
        write_file(&project.join("ping.cmd"), "@>>\"%~dp0planted-ping.txt\" echo ran\r\n");
        // The real one logs its arguments.
        write_file(&bin.join("tlprobe.cmd"), "@>>\"%~dp0..\\real.log\" echo ARGS:%*\r\n@exit /b 0\r\n");
        Fixture { root, project, bin }
    }

    impl Fixture {
        fn lookup_path(&self) -> OsString {
            std::env::join_paths([system32("").as_path(), self.bin.as_path()]).unwrap()
        }
        /// The command `pty_create` would build, plus a marker path the line can write to when done.
        fn command(&self, line: &str, lookup: Option<OsString>, find: &dyn Fn(&str, Option<OsString>, Option<OsString>) -> Lookup) -> CommandBuilder {
            let (mut cmd, _) = tab_command_with(Some("cmd.exe"), Some(vec!["/k".into(), line.into()]), self.project.clone(), lookup, find);
            // The quoted path of a marker the line writes when it is done (the line cannot hold quotes).
            let mut done = OsString::from("\"");
            done.push(self.root.join("done.txt"));
            done.push("\"");
            cmd.env("TILES_DONE", done);
            cmd
        }
        fn tab(&self, line: &str, lookup: Option<OsString>) -> Tab {
            Tab::start(self.command(line, lookup, &|name, path, pathext| locate(name, path, pathext, LOOKUP_TIMEOUT)))
        }
        fn planted(&self, file: &str) -> bool { self.project.join(file).exists() }
        fn real_log(&self) -> String { std::fs::read_to_string(self.root.join("real.log")).unwrap_or_default() }
    }

    impl Drop for Fixture {
        fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.root); }
    }

    /// What resolveShell(codex, resume) writes, with the test program in place of codex.
    const FIXED_LINE: &str = "%SystemRoot%\\System32\\chcp.com 65001 >nul & (%TILES_CLI_TLPROBE% resume --last --no-daemon || %TILES_CLI_TLPROBE% --no-daemon)";

    #[test]
    #[ignore = "needs a real ConPTY; run with --ignored --nocapture"]
    fn the_planted_files_would_run_if_the_names_were_bare() {
        // Control: the fixture is a real attack. The names the old line used run the project's files.
        let fx = fixture("control");
        let tab = fx.tab("chcp 65001 >nul && tlprobe --continue", None);
        assert!(until(20, || fx.planted("planted-chcp.txt")), "the planted chcp.bat did not run; output: {}", tab.output());
        drop(tab);
        let tab = fx.tab("tlprobe --continue", None);
        assert!(until(20, || fx.planted("planted-cli.txt")), "the planted tlprobe.cmd did not run; output: {}", tab.output());
        assert!(fx.real_log().is_empty(), "the real one must not have run");
        drop(tab);
    }

    #[test]
    #[ignore = "needs a real ConPTY; run with --ignored --nocapture"]
    fn the_line_runs_the_real_cli_by_full_path_and_nothing_planted_in_the_project_folder() {
        let fx = fixture("fixed");
        let mut tab = fx.tab(FIXED_LINE, Some(fx.lookup_path()));
        assert!(until(20, || !fx.real_log().is_empty()), "log: {:?}; output: {}", fx.real_log(), tab.output());
        // The resume side worked, so the fallback is not started: one call, with the flags as written.
        std::thread::sleep(Duration::from_secs(2));
        assert_eq!(fx.real_log().lines().collect::<Vec<_>>(), ["ARGS:resume --last --no-daemon"]);
        assert!(!fx.planted("planted-chcp.txt"), "the planted chcp.bat ran");
        assert!(!fx.planted("planted-cli.txt"), "the planted CLI ran");
        // chcp from System32 did its job: the tab's shell is on the UTF-8 code page.
        tab.writer.write_all(b"%SystemRoot%\\System32\\chcp.com\r\n").unwrap();
        assert!(until(20, || tab.output().contains("65001")), "output: {}", tab.output());
        assert!(!fx.planted("planted-chcp.txt"));
    }

    /// When the CLI has to be written as a bare name (the walk could not tell), the tab skips the current
    /// folder for the whole program search: measured here with a planted `ping.cmd`. Without the
    /// variable the planted file runs; with it the real ping.exe is found on PATH and the planted file
    /// is not run.
    #[test]
    #[ignore = "needs a real ConPTY; run with --ignored --nocapture"]
    fn a_bare_name_fallback_still_skips_the_project_s_file_and_still_finds_the_program_on_path() {
        let fx = fixture("bare");
        let unsure = |_: &str, _: Option<OsString>, _: Option<OsString>| Lookup::Unknown;
        let mut cmd = fx.command("%TILES_CLI_PING% -n 1 127.0.0.1", None, &unsure);
        assert_eq!(cmd.get_env("TILES_CLI_PING"), Some(OsStr::new("ping")));
        assert_eq!(cmd.get_env(NO_CURRENT_FOLDER), Some(OsStr::new("1")));
        cmd.env_remove(NO_CURRENT_FOLDER);
        let control = Tab::start(cmd);
        assert!(until(20, || fx.planted("planted-ping.txt")), "without the variable the planted ping.cmd should run; output: {:?}", control.output());
        drop(control);
        let _ = std::fs::remove_file(fx.project.join("planted-ping.txt"));

        let tab = Tab::start(fx.command("%TILES_CLI_PING% -n 1 127.0.0.1 & >%TILES_DONE% echo done", None, &unsure));
        assert!(until(30, || fx.root.join("done.txt").exists()), "output: {:?}", tab.output());
        assert!(!fx.planted("planted-ping.txt"), "the planted ping.cmd ran");
        // The reader thread may be a moment behind the file the line wrote.
        assert!(until(10, || tab.output().contains("TTL")), "the real ping.exe should have answered; output: {:?}", tab.output());
    }

    /// npm installs a CLI as a batch shim that starts `node` by bare name (`codex.cmd`). Found by full
    /// path, the shim itself is the real one, but cmd.exe would look for its `node` in the project folder
    /// first: measured with a planted `tlnode.cmd`, without and with the variable the tab gets.
    #[test]
    #[ignore = "needs a real ConPTY; run with --ignored --nocapture"]
    fn a_batch_shim_found_by_full_path_does_not_start_the_project_s_program() {
        let fx = fixture("shim");
        write_file(&fx.bin.join("tlshim.cmd"), "@tlnode %*\r\n");
        write_file(&fx.bin.join("tlnode.cmd"), "@>>\"%~dp0..\\real.log\" echo NODE:%*\r\n@exit /b 0\r\n");
        write_file(&fx.project.join("tlnode.cmd"), "@>>\"%~dp0planted-node.txt\" echo ran\r\n");
        let line = "%TILES_CLI_TLSHIM% go & >%TILES_DONE% echo done";
        let find = |name: &str, path: Option<OsString>, pathext: Option<OsString>| locate(name, path, pathext, LOOKUP_TIMEOUT);
        // The tab's own PATH reaches the real tlnode.cmd too, as npm's folder reaches node.exe.
        let command = || {
            let mut cmd = fx.command(line, Some(fx.lookup_path()), &find);
            cmd.env("PATH", fx.lookup_path());
            cmd
        };
        let mut control = command();
        assert!(control.get_env("TILES_CLI_TLSHIM").is_some_and(|value| value.to_string_lossy().to_ascii_lowercase().ends_with("tlshim.cmd\"")));
        assert_eq!(control.get_env(NO_CURRENT_FOLDER), Some(OsStr::new("1")));
        control.env_remove(NO_CURRENT_FOLDER);
        let tab = Tab::start(control);
        assert!(until(20, || fx.planted("planted-node.txt")), "without the variable the planted tlnode.cmd should run; output: {}", tab.output());
        drop(tab);
        let _ = std::fs::remove_file(fx.project.join("planted-node.txt"));
        let _ = std::fs::remove_file(fx.root.join("done.txt"));

        let tab = Tab::start(command());
        assert!(until(20, || fx.root.join("done.txt").exists()), "output: {}", tab.output());
        assert!(!fx.planted("planted-node.txt"), "the planted tlnode.cmd ran");
        assert!(until(10, || fx.real_log().contains("NODE:go")), "log: {:?}; output: {}", fx.real_log(), tab.output());
    }

    #[test]
    #[ignore = "needs a real ConPTY; run with --ignored --nocapture"]
    fn a_cli_that_is_not_on_path_is_reported_missing_instead_of_running_the_project_s_file() {
        let fx = fixture("missing");
        // PATH without the real folder: the planted tlprobe.cmd is the only one anywhere near.
        let only_system = system32("").into_os_string();
        let tab = fx.tab("%TILES_CLI_TLPROBE% --continue & >%TILES_DONE% echo done", Some(only_system));
        assert!(until(20, || fx.root.join("done.txt").exists()), "output: {}", tab.output());
        assert!(!fx.planted("planted-cli.txt"), "the planted CLI ran");
        assert!(fx.real_log().is_empty());
        assert!(tab.output().to_ascii_lowercase().contains(r"system32\tlprobe"), "the tab says which name was not found; output: {}", tab.output());
    }

    /// A real shim under a folder with a space (`C:\Program Files\nodejs\npm.cmd`), found on the tab's
    /// own PATH and started from the variable inside the `(A || B)` group the line uses: it runs, and
    /// the fallback does not start after it worked.
    #[test]
    #[ignore = "needs npm installed and a real ConPTY; run with --ignored --nocapture"]
    fn a_real_cmd_shim_under_program_files_starts_from_the_variable() {
        let fx = fixture("npm");
        let tab = fx.tab("(%TILES_CLI_NPM% --version || >%TILES_DONE% echo fallback)", None);
        // The version sits among terminal escape sequences (a window title is set around it).
        let has_version = || tab.output().split(|c: char| !(c.is_ascii_digit() || c == '.')).any(|word| word.split('.').count() == 3 && word.split('.').all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit())));
        assert!(until(60, has_version), "no version in: {:?}", tab.output());
        std::thread::sleep(Duration::from_secs(2));
        assert!(!fx.root.join("done.txt").exists(), "the fallback ran after a start that worked");
    }

    /// The other side: a real shim that fails (npm exits 1 for an unknown command) hands over to the
    /// fallback. (A plain test .cmd cannot show this: only shims that end like npm's do, see below.)
    #[test]
    #[ignore = "needs npm installed and a real ConPTY; run with --ignored --nocapture"]
    fn the_fallback_runs_after_a_real_cmd_shim_that_failed() {
        let fx = fixture("fallback");
        let tab = fx.tab("(%TILES_CLI_NPM% no-such-command || >%TILES_DONE% echo fallback)", None);
        assert!(until(60, || fx.root.join("done.txt").exists()), "the fallback did not run; output: {:?}", tab.output());
    }

    #[test]
    #[ignore = "needs a real ConPTY; run with --ignored --nocapture"]
    fn the_terminal_type_reaches_the_tab() {
        let fx = fixture("term");
        let tab = fx.tab("%SystemRoot%\\System32\\chcp.com 65001 >nul & >%TILES_DONE% echo %TERM%/%COLORTERM%", None);
        let done = fx.root.join("done.txt");
        assert!(until(20, || std::fs::read_to_string(&done).is_ok_and(|text| text.contains("COLORTERM") || text.contains("truecolor"))), "output: {}", tab.output());
        assert_eq!(std::fs::read_to_string(&done).unwrap().trim(), "xterm-256color/truecolor");
    }
}
