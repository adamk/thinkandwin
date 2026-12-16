// Records are scoped to this Windows user. Keep variable-size OAuth and journal
// data in separate encrypted files so no record is split across credentials.
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Write},
    path::PathBuf,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    },
};

#[derive(Debug, PartialEq)]
pub enum Error {
    NoEntry,
    Storage,
}
impl From<io::Error> for Error {
    fn from(_: io::Error) -> Self {
        Self::Storage
    }
}
pub fn directory() -> Result<PathBuf, Error> {
    let root = PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or(Error::Storage)?);
    if !root.is_absolute() {
        return Err(Error::Storage);
    }
    let path = root.join("app.thinkandwin.desktop").join("secure");
    fs::create_dir_all(&path)?;
    Ok(path)
}

fn protect(bytes: &[u8], context: &[u8], encrypt: bool) -> Result<Vec<u8>, Error> {
    fn blob(data: &[u8]) -> Result<CRYPT_INTEGER_BLOB, Error> {
        Ok(CRYPT_INTEGER_BLOB {
            cbData: data.len().try_into().map_err(|_| Error::Storage)?,
            pbData: data.as_ptr().cast_mut(),
        })
    }
    let input = blob(bytes)?;
    let entropy = blob(context)?;
    let mut out = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // DPAPI reads input and entropy only during this call. The output belongs
    // to LocalAlloc and is copied before releasing it with LocalFree.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                null(),
                &entropy,
                null_mut(),
                null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                &entropy,
                null_mut(),
                null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        if ok == 0 || out.pbData.is_null() {
            return Err(Error::Storage);
        }
        let data = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData.cast());
        Ok(data)
    }
}
pub struct Entry {
    path: PathBuf,
    context: String,
}
impl Entry {
    pub fn new(service: &str, name: &str) -> Result<Self, Error> {
        Ok(Self::at(directory()?, service, name))
    }
    fn at(dir: PathBuf, service: &str, name: &str) -> Self {
        let context = format!("{service}\0{name}");
        let digest = Sha256::digest(context.as_bytes());
        let name: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
        let path = dir.join(format!("{name}.bin"));
        Self { path, context }
    }
    pub fn get_password(&self) -> Result<String, Error> {
        let encrypted = match fs::read(&self.path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Err(Error::NoEntry),
            result => result?,
        };
        String::from_utf8(protect(&encrypted, self.context.as_bytes(), false)?)
            .map_err(|_| Error::Storage)
    }
    pub fn set_password(&self, value: &str) -> Result<(), Error> {
        let data = protect(value.as_bytes(), self.context.as_bytes(), true)?;
        let tmp = self.path.with_extension(uuid::Uuid::new_v4().to_string());
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)?;
        let result = (|| -> io::Result<()> {
            file.write_all(&data)?;
            file.sync_all()?;
            drop(file);
            fs::rename(&tmp, &self.path)
        })();
        if result.is_err() {
            let _ = fs::remove_file(tmp);
        }
        result?;
        Ok(())
    }
    pub fn delete_credential(&self) -> Result<(), Error> {
        match fs::remove_file(&self.path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Err(Error::NoEntry),
            res => res.map_err(Into::into),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn user_store_round_trip_replacement_corruption_and_isolation() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&dir).unwrap();
        let item = Entry::at(dir.clone(), "demo", "journal");
        let other = Entry::at(dir.clone(), "demo", "quotes");
        assert_eq!(item.get_password(), Err(Error::NoEntry));
        item.set_password("before").unwrap();
        let sample = "synthetic record".repeat(700);
        item.set_password(&sample).unwrap();
        assert_eq!(item.get_password().unwrap(), sample);
        let bytes = fs::read(&item.path).unwrap();
        assert!(!bytes.windows(9).any(|v| v == b"synthetic"));
        fs::copy(&item.path, &other.path).unwrap();
        assert_eq!(other.get_password(), Err(Error::Storage));
        fs::write(&item.path, b"truncated").unwrap();
        assert_eq!(item.get_password(), Err(Error::Storage));
        item.delete_credential().unwrap();
        assert_eq!(item.get_password(), Err(Error::NoEntry));
        fs::remove_dir_all(dir).unwrap();
    }
}
