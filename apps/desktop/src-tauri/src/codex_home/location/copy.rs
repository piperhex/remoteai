pub(super) use remoteai_home::copy::published;

pub(super) fn install(
    source: &std::path::Path,
    target: &std::path::Path,
    id: uuid::Uuid,
) -> Result<(), String> {
    remoteai_home::copy::install_agent(source, target, id).map_err(|error| {
        eprintln!("Agent Hub home copy failed: {error}");
        super::FAILED.to_owned()
    })
}
