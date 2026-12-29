use argon2::{password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString}, Argon2};
use rand::{distr::Alphanumeric, Rng};
use sha2::{Digest, Sha256};

pub fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
}
pub fn random_token() -> String {
    rand::rng().sample_iter(&Alphanumeric).take(40).map(char::from).collect()
}
pub fn sha(s: &str) -> String { hex::encode(Sha256::digest(s.as_bytes())) }

pub fn hash_password(p: &str) -> String {
    let mut salt_bytes = [0u8; 16];
    rand::rng().fill(&mut salt_bytes);
    let salt = SaltString::encode_b64(&salt_bytes).unwrap();
    Argon2::default().hash_password(p.as_bytes(), &salt).unwrap().to_string()
}
pub fn verify_password(p: &str, h: &str) -> bool {
    PasswordHash::new(h).map(|ph| Argon2::default().verify_password(p.as_bytes(), &ph).is_ok()).unwrap_or(false)
}
pub fn valid_email(e: &str) -> bool {
    let e = e.trim();
    e.len() <= 254 && e.contains('@') && !e.starts_with('@') && !e.ends_with('@') && !e.contains(' ')
}
pub fn valid_password(p: &str) -> bool { p.len() >= 8 && p.len() <= 128 }
