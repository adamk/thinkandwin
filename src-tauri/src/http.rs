// Keep authentication on each request. Clients own only the transport pool.
use reqwest::Client;
use std::sync::OnceLock;

pub fn pooled(write: bool) -> Result<Client, reqwest::Error> {
    static READ: OnceLock<Client> = OnceLock::new();
    static WRITE: OnceLock<Client> = OnceLock::new();
    let slot = if write { &WRITE } else { &READ };
    if let Some(client) = slot.get() {
        return Ok(client.clone());
    }
    let mut builder = Client::builder().redirect(reqwest::redirect::Policy::none());
    if write {
        builder = builder
            .timeout(std::time::Duration::from_secs(12))
            .retry(reqwest::retry::never());
    }
    let client = builder.build()?;
    Ok(slot.get_or_init(|| client).clone())
}
