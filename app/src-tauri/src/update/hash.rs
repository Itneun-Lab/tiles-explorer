//! SHA-256 with Windows CNG (bcrypt), lower-case hex.

use std::io::Read;
use std::path::Path;

pub struct Sha256 {
    #[cfg(windows)]
    hash: windows::Win32::Security::Cryptography::BCRYPT_HASH_HANDLE,
}

#[cfg(windows)]
impl Sha256 {
    pub fn new() -> Result<Self, String> {
        use windows::Win32::Security::Cryptography::*;
        let mut hash = BCRYPT_HASH_HANDLE::default();
        let status = unsafe { BCryptCreateHash(BCRYPT_SHA256_ALG_HANDLE, &mut hash, None, None, 0) };
        if status.is_err() { return Err(format!("SHA-256을 준비하지 못했습니다(0x{:08x}).", status.0)); }
        Ok(Self { hash })
    }

    pub fn update(&mut self, data: &[u8]) -> Result<(), String> {
        let status = unsafe { windows::Win32::Security::Cryptography::BCryptHashData(self.hash, data, 0) };
        if status.is_err() { return Err(format!("SHA-256 계산 실패(0x{:08x}).", status.0)); }
        Ok(())
    }

    pub fn finish(self) -> Result<String, String> {
        let mut out = [0u8; 32];
        let status = unsafe { windows::Win32::Security::Cryptography::BCryptFinishHash(self.hash, &mut out, 0) };
        if status.is_err() { return Err(format!("SHA-256 계산 실패(0x{:08x}).", status.0)); }
        Ok(out.iter().map(|b| format!("{b:02x}")).collect())
    }
}

#[cfg(windows)]
impl Drop for Sha256 {
    fn drop(&mut self) {
        unsafe { let _ = windows::Win32::Security::Cryptography::BCryptDestroyHash(self.hash); }
    }
}

#[cfg(not(windows))]
impl Sha256 {
    pub fn new() -> Result<Self, String> { Err("Windows에서만 지원합니다.".into()) }
    pub fn update(&mut self, _data: &[u8]) -> Result<(), String> { Ok(()) }
    pub fn finish(self) -> Result<String, String> { Err("Windows에서만 지원합니다.".into()) }
}

pub fn file_sha256(path: &Path) -> Result<String, String> {
    let mut file = std::fs::File::open(path).map_err(|e| format!("파일을 열지 못했습니다: {e}"))?;
    let mut sha = Sha256::new()?;
    let mut buffer = vec![0u8; 256 * 1024];
    loop {
        let n = file.read(&mut buffer).map_err(|e| format!("파일을 읽지 못했습니다: {e}"))?;
        if n == 0 { break; }
        sha.update(&buffer[..n])?;
    }
    sha.finish()
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn known_digests() {
        let digest = |data: &[u8]| { let mut s = Sha256::new().unwrap(); s.update(data).unwrap(); s.finish().unwrap() };
        assert_eq!(digest(b""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        assert_eq!(digest(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        let path = std::env::temp_dir().join(format!("tiles-update-hash-{}.bin", std::process::id()));
        std::fs::write(&path, vec![b'a'; 300_000]).unwrap();
        let mut s = Sha256::new().unwrap();
        s.update(&vec![b'a'; 300_000]).unwrap();
        assert_eq!(file_sha256(&path).unwrap(), s.finish().unwrap());
        let _ = std::fs::remove_file(path);
    }
}
