#[derive(serde::Serialize)]
pub(crate) struct InstalledPackage {
    version: String,
    arch: &'static str,
}

#[cfg(windows)]
fn current_package() -> windows::core::Result<Option<InstalledPackage>> {
    use windows::{
        core::HSTRING,
        Management::Deployment::{PackageManager, PackageTypes},
        System::ProcessorArchitecture,
    };

    let _runtime = crate::winrt_apartment::RuntimeGuard::initialize()?;
    let family = HSTRING::from("OpenAI.Codex_2p2nqsd0c76g0");
    let packages = PackageManager::new()?
        .FindPackagesByUserSecurityIdPackageFamilyNameWithPackageTypes(
            &HSTRING::new(),
            &family,
            PackageTypes::Main,
        )?;
    let mut installs = Vec::new();
    for package in packages {
        let id = package.Id()?;
        let arch = match id.Architecture()? {
            ProcessorArchitecture::X64 => "x64",
            ProcessorArchitecture::Arm64 => "arm64",
            _ => continue,
        };
        let v = id.Version()?;
        installs.push(((v.Major, v.Minor, v.Build, v.Revision), arch));
    }
    Ok(installs
        .into_iter()
        .max()
        .map(|((a, b, c, d), arch)| InstalledPackage {
            version: format!("{a}.{b}.{c}.{d}"),
            arch,
        }))
}

#[tauri::command]
pub(crate) async fn installed_chatgpt_package() -> Result<Option<InstalledPackage>, String> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(current_package)
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string());
    #[cfg(not(windows))]
    Ok(None)
}
