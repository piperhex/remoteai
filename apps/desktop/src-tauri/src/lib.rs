mod account_archive;
mod account_quota_history;
mod agent_identity;
mod aggregate_api;
mod aggregate_failover;
mod aggregate_scheduler;
mod aggregate_sync;
mod android_display;
mod antigravity_accounts;
mod antigravity_provider;
mod auth;
mod autostart;
mod browser;
mod browser_home;
mod ccs_import;
mod chatgpt_launch;
mod chatgpt_package;
mod chrome_plugin;
mod claude_accounts;
mod claude_code;
mod claude_code_provider;
mod claude_desktop;
mod cli_gui;
mod client_integration;
mod client_lifecycle;
mod cloud;
mod codex_api;
mod codex_config;
mod codex_connection;
mod codex_gui;
mod codex_home;
mod codex_notification;
mod codex_runtime;
mod codex_service_status;
mod codex_settings;
mod codex_usage_cost_rates;
mod codex_usage_summary;
mod commands;
mod computer_use;
mod conversation_hub;
mod coze;
mod default_browser;
mod desktop_open;
#[cfg(windows)]
mod desktop_service;
mod download_files;
mod dream_skin;
mod dream_skin_community;
mod dream_skin_market;
#[cfg(any(target_os = "windows", target_os = "macos"))]
mod dream_skin_native;
#[cfg(any(target_os = "windows", target_os = "macos"))]
mod dream_skin_resources;
mod error_logs;
mod file_icons;
mod floating_bubble;
mod grok_provider;
mod gui_terminal;
mod gui_tool_watch;
#[cfg(windows)]
mod installer_lifecycle;
mod keyboard_shortcuts;
mod launch_options;
mod local_proxy;
mod main_window;
mod model_fingerprint;
mod models;
mod native_rtc;
mod network_proxy;
mod oauth;
mod official_models;
mod official_plugins;
mod open_code;
mod platform;
mod port_manager;
mod port_mapping;
mod preset_provider;
mod prompt_plugins;
mod provider_api_cache;
mod provider_browser;
mod provider_connectivity;
mod provider_discovery;
mod provider_models;
mod provider_platform;
mod providers;
mod quota_display;
mod quota_window_sync;
mod remote_chat;
mod remote_command;
mod remote_control;
mod remote_desktop;
mod remote_websocket;
mod remoteai_home;
mod rollout_metadata;
mod skills_market;
mod storage;
mod storage_cleanup;
mod system_proxy;
mod system_tray;
mod task_pet;
mod third_party_apps;
mod totp_qr;
mod update_peers;
mod usage_subscription;
mod web_server;
mod web_session_login;
mod webview_windows;
#[cfg(target_os = "windows")]
mod windows_client_processes;
#[cfg(windows)]
mod windows_icon;
#[cfg(target_os = "windows")]
mod windows_plugin_host;
#[cfg(all(test, windows))]
mod windows_test_resources;
#[cfg(windows)]
mod winrt_apartment;

use oauth::AppState;
use tauri::Manager;
use tauri_plugin_deep_link::DeepLinkExt;
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if codex_gui::git::tool::answer_ssh_prompt() {
        return;
    }
    if desktop_open::invalid_shell_launch(std::env::args_os()) {
        return;
    }
    #[cfg(windows)]
    if desktop_service::run_helper() {
        return;
    }
    #[cfg(windows)]
    if let Err(error) = installer_lifecycle::wait_before_startup() {
        eprintln!("failed to wait for the Windows installer: {error}");
        return;
    }
    #[cfg(all(windows, debug_assertions))]
    if windows_plugin_host::run_probe() {
        return;
    }
    #[cfg(windows)]
    if let Some(result) = windows_plugin_host::handoff() {
        if let Err(error) = result {
            eprintln!("{error}");
            std::process::exit(1);
        }
        return;
    }
    if chrome_plugin::run_helper() {
        return;
    }
    if computer_use::run_helper() {
        return;
    }
    if remote_command::run_helper() {
        return;
    }
    if std::env::args_os().any(|argument| argument == "--print-local-proxy-token") {
        println!("{}", providers::LOCAL_PROXY_TOKEN);
        return;
    }
    let launch_options = match launch_options::LaunchOptions::from_environment() {
        Ok(options) => options,
        Err(error) => {
            eprintln!("{error}\nUsage: csw --headless --port=<1-65535>");
            std::process::exit(2);
        }
    };
    #[cfg(target_os = "linux")]
    if let Err(error) = platform::linux::initialize_desktop() {
        eprintln!("failed to start Remote AI: {error}");
        std::process::exit(1);
    }
    let mut context = tauri::generate_context!();
    if launch_options.headless {
        context.config_mut().app.windows.clear();
    } else if let Some(main) = context
        .config_mut()
        .app
        .windows
        .iter_mut()
        .find(|w| w.label == "main")
    {
        main.create = false;
    }

    let mut builder = tauri::Builder::default();
    if context.config().identifier == ::remoteai_home::IDENTIFIER {
        match crate::remoteai_home::start() {
            Ok(Some(session)) => {
                builder = builder
                    .manage(tauri::path::AppDataDirectory(session.home.clone()))
                    .manage(session);
            }
            Ok(None) => return,
            Err(error) => {
                eprintln!("Cannot open RemoteAI Home: {error}");
                return;
            }
        }
    }
    builder
        .manage(desktop_open::OpenQueue::startup(launch_options.headless))
        .manage(download_files::DownloadFileState::default())
        .append_invoke_initialization_script(platform::interface_locale::initialization_script())
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            // Validate again after the platform's single-instance argument transport.
            if desktop_open::invalid_shell_launch(&args) {
                return;
            }
            match launch_options::LaunchOptions::parse(args.iter().cloned()) {
                Ok(options) if options.headless => {
                    if let Some(port) = options.port {
                        if let Err(error) = web_server::restart_at_port(app, port) {
                            eprintln!("failed to apply headless launch request: {error}");
                        }
                    }
                }
                Ok(_) => desktop_open::second_launch(app, &args, &cwd),
                Err(error) => eprintln!("invalid launch request: {error}"),
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .manage(AppState::default())
        .manage(storage_cleanup::State::default())
        .manage(local_proxy::history_cleanup::State::default())
        .manage(native_rtc::State::default())
        .manage(remoteai_android_display::Manager::default())
        .manage(android_display::workspaces::Registry::default())
        .manage(remote_chat::crypto::State::default())
        .manage(remote_chat::conversation_tools::State::default())
        .manage(remote_command::agent_hub::Actions::default())
        .manage(remote_command::cua::Host::default())
        .manage(conversation_hub::synchronization::native::State::default())
        .manage(coze::CozeState::default())
        .manage(codex_gui::GuiState::default())
        .manage(std::sync::Arc::new(gui_tool_watch::Registry::default()))
        .manage(std::sync::Arc::new(usage_subscription::Registry::default()))
        .manage(cli_gui::CliGuiState::default())
        .manage(provider_browser::automation::State::default())
        .manage(provider_browser::media::TrayState::default())
        .manage(provider_browser::mappings::State::default())
        .manage(browser_home::State::default())
        .manage(codex_gui::dropped_files::DroppedFilesState::default())
        .manage(gui_terminal::ssh_drop::SshDropState::default())
        .manage(codex_gui::file_preview::PreviewSessions::default())
        .manage(codex_gui::notification_navigation::NavigationState::default())
        .manage(codex_gui::releases::CliUpdateState::default())
        .manage(codex_gui::scheduled_tasks::ScheduledTasksState::default())
        .manage(gui_terminal::workspace::Registry::default())
        .manage(std::sync::Arc::new(gui_terminal::TerminalState::default()))
        .manage(std::sync::Arc::new(csw_ssh_client::Client::default()))
        .manage(std::sync::Arc::new(
            gui_terminal::links::LinkState::default(),
        ))
        .manage(codex_gui::git::GitState::default())
        .manage(codex_gui::web::WebEventState::default())
        .manage(codex_gui::model_settings::ModelSettingsState::default())
        .manage(codex_gui::context_settings::ContextSettingsState::default())
        .manage(ccs_import::ImportState::default())
        .manage(main_window::MainWindowStateCache::default())
        .manage(main_window::CloseBehaviorState::default())
        .manage(floating_bubble::BubbleLifecycle::default())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            provider_browser::user_agents::observe_session(app.handle());
            #[cfg(windows)]
            app.manage(system_tray::quick_menu::QuickMenuState::default());
            #[cfg(windows)]
            installer_lifecycle::setup(app.handle())?;
            codex_home::initialize_paths(app.handle())?;
            // Register the local Home before the first webview can request administrator access.
            #[cfg(windows)]
            let startup_consent = if launch_options.headless {
                None
            } else {
                computer_use::administrator::startup::begin(app.handle())
            };
            if let Some(config) = app.config().app.windows.iter().find(|w| w.label == "main") {
                let main = webview_windows::main_builder(app.handle(), config)?;
                provider_browser::tab_windows::with_tab_windows(app.handle(), main).build()?;
            }
            storage::migrate_app_settings_for_version(app.handle())?;
            let settings = storage::read_app_settings(app.handle())?;
            client_integration::setup(app.handle())?;
            if let Err(error) = error_logs::setup(app.handle()) {
                eprintln!("failed to initialize error logs: {error}");
            }
            third_party_apps::capture_running_app_paths(app.handle());
            codex_home::initialize(&settings);
            coze::restore(app.handle());
            main_window::configure_close_behavior(app.handle(), settings.close_to_tray);
            if let Err(error) = system_proxy::configure(&settings.network_proxy) {
                eprintln!("failed to restore the network proxy setting: {error}");
            }
            if let Err(error) = autostart::restore_preference(app.handle()) {
                eprintln!("failed to restore the startup setting: {error}");
            }
            if !launch_options.headless {
                main_window::restore_or_set_default(app)?;
            }
            commands::initialize_local_state(app.handle());
            codex_gui::releases::start(app.handle());
            codex_gui::push_notifications::start(app.handle(), &settings);
            chrome_plugin::refresh_on_startup();
            antigravity_accounts::setup(app.handle());
            #[cfg(any(target_os = "linux", all(debug_assertions, windows)))]
            if let Err(error) = app.deep_link().register_all() {
                eprintln!("failed to register desktop import links: {error}");
            }
            match app.deep_link().get_current() {
                Ok(Some(urls)) => {
                    for url in urls {
                        codex_gui::notification_navigation::handle_url(app.handle(), &url);
                    }
                }
                Ok(None) => {}
                Err(error) => eprintln!("failed to read the startup import link: {error}"),
            }
            let import_app = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    codex_gui::notification_navigation::handle_url(&import_app, &url);
                }
            });
            if !launch_options.headless {
                dream_skin::start_background_updates();
                if let Err(error) = codex_runtime::setup(app.handle()) {
                    eprintln!("failed to initialize the Codex renderer channel: {error}");
                }
            }
            match local_proxy::restore_local_proxy_if_enabled(app.handle()) {
                Ok(true) => {}
                Ok(false) => providers::cleanup_stale_local_proxy_config(app.handle())?,
                Err(error) => {
                    eprintln!("failed to restore local proxy: {error}");
                    providers::cleanup_stale_local_proxy_config(app.handle())?;
                }
            }
            official_models::setup(app.handle().clone());
            if !launch_options.headless {
                system_tray::setup(app)?;
                if let Err(error) = keyboard_shortcuts::setup(app.handle()) {
                    eprintln!("failed to initialize keyboard shortcuts: {error}");
                }
                floating_bubble::setup(app.handle())?;
            }
            if let Err(error) = web_server::setup(app.handle(), launch_options.port) {
                if launch_options.headless {
                    return Err(std::io::Error::other(error).into());
                }
                eprintln!("failed to restore web version server: {error}");
            }
            codex_gui::scheduled_tasks::start(app.handle());
            update_peers::setup(app.handle())?;
            cloud::start_client_updates(app.handle())?;
            remote_control::start(app.handle().clone());
            remote_command::start(app.handle().clone());
            cloud::start_official_usage_reporting(app.handle().clone());
            if !launch_options.headless {
                computer_use::start(app.handle().clone());
                remote_chat::start(app.handle().clone());
                #[cfg(windows)]
                desktop_service::start(app.handle(), startup_consent);
            }
            Ok(())
        })
        .on_page_load(|webview, payload| {
            codex_gui::file_preview::handle_page_load(webview, payload);
            provider_browser::handle_page_load(webview, payload);
        })
        .on_window_event(|window, event| {
            codex_gui::file_preview::handle_window_event(window, event);
            if window.label() == "main" {
                if matches!(
                    event,
                    tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_)
                ) {
                    main_window::remember(window);
                }
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    main_window::remember_and_save(window);
                    if main_window::close_to_tray(window) {
                        api.prevent_close();
                        match window.hide() {
                            Ok(()) => provider_browser::media::sync_tray(window, true),
                            Err(error) => eprintln!("Failed to hide main window: {error}"),
                        }
                    } else {
                        window.app_handle().exit(0);
                    }
                }
                if matches!(event, tauri::WindowEvent::Focused(true)) {
                    provider_browser::media::sync_tray(window, false);
                }
            }
            if window.label() == local_proxy::TOKEN_USAGE_WINDOW_LABEL
                || window.label().starts_with("remote-display-")
            {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.destroy();
                }
            }
            task_pet::handle_close(window, event);
            if window.label() == web_session_login::WINDOW_LABEL {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    if let Err(error) = window.destroy() {
                        eprintln!("failed to close ChatGPT web login window: {error}");
                    }
                }
            }
            floating_bubble::handle_window_event(window, event);
            #[cfg(windows)]
            system_tray::quick_menu::handle_window_event(window, event);
        })
        .invoke_handler(tauri::generate_handler![
            keyboard_shortcuts::get_keyboard_shortcuts,
            keyboard_shortcuts::set_keyboard_shortcut,
            download_files::download_file_action,
            download_files::push::set_download_watch,
            download_files::write::download_file_write,
            coze::commands::coze_status,
            coze::commands::coze_install,
            coze::commands::coze_start,
            coze::commands::coze_stop,
            update_peers::commands::download_shared_app_update,
            update_peers::commands::install_shared_app_update,
            remote_desktop::remote_desktop_open,
            #[cfg(windows)]
            remote_desktop::stream::tablet::tablet_display,
            remote_desktop::remote_desktop_renew,
            #[cfg(windows)]
            desktop_service::remote_desktop_service_status,
            #[cfg(windows)]
            desktop_service::remote_desktop_service_install,
            #[cfg(windows)]
            desktop_service::remote_desktop_service_uninstall,
            remote_desktop::permissions::remote_desktop_permissions,
            remote_desktop::system_permissions::remote_desktop_system_permissions,
            remote_desktop::system_permissions::remote_desktop_repair_system_permission,
            remote_desktop::remote_desktop_frame,
            remote_desktop::remote_desktop_input,
            remote_desktop::input_focus::remote_desktop_input_focus,
            remote_desktop::clipboard::remote_desktop_clipboard,
            remote_desktop::local_clipboard::remote_desktop_read_local_clipboard,
            remote_desktop::local_clipboard::remote_desktop_write_local_clipboard,
            remote_desktop::clipboard_stream::local::remote_desktop_local_file_clipboard,
            remote_desktop::remote_desktop_close,
            remote_desktop::stream::remote_desktop_stream_open,
            remote_desktop::stream::remote_desktop_stream_available,
            remote_desktop::stream::remote_desktop_stream_signal,
            remote_desktop::stream::remote_desktop_stream_update,
            #[cfg(any(windows, target_os = "macos"))]
            remote_desktop::stream::privacy::remote_desktop_privacy,
            remote_desktop::security::remote_desktop_security,
            remote_desktop::stream::remote_desktop_stream_status,
            remote_desktop::stream::remote_desktop_stream_close,
            #[cfg(windows)]
            system_tray::quick_menu::quick_menu_snapshot,
            #[cfg(windows)]
            system_tray::quick_menu::quick_menu_present,
            #[cfg(windows)]
            system_tray::quick_menu::quick_menu_dismiss,
            #[cfg(windows)]
            system_tray::quick_menu::quick_menu_activate,
            #[cfg(windows)]
            system_tray::lounge::lounge_tray_update,
            #[cfg(windows)]
            system_tray::lounge::lounge_tray_snapshot,
            #[cfg(windows)]
            system_tray::lounge::lounge_tray_present,
            #[cfg(windows)]
            system_tray::lounge::lounge_tray_activate,
            codex_gui::codex_gui_connect,
            cli_gui::cli_gui_request,
            claude_accounts::claude_account_request,
            antigravity_accounts::antigravity_account_request,
            claude_accounts::authorization_browser::open_claude_authorization,
            codex_gui::dictation::codex_gui_dictation_prepare,
            codex_gui::dictation::codex_gui_dictation_transcribe,
            codex_gui::dictation::codex_gui_dictation_cancel,
            codex_gui::help_assistant::remote_ai_help_status,
            codex_gui::help_assistant::remote_ai_help_ask,
            codex_gui::help_assistant::control::remote_ai_help_cancel,
            codex_gui::help_assistant::remote_ai_help_questions,
            codex_gui::notification_navigation::codex_gui_take_notification_navigation,
            codex_gui::scheduled_tasks::codex_gui_scheduled_tasks,
            codex_gui::clipboard::codex_gui_clipboard_files,
            codex_gui::dropped_files::codex_gui_dropped_files,
            codex_gui::attachment_preview::codex_gui_attachment_preview,
            codex_gui::image_actions::codex_gui_image_action,
            codex_gui::account_selection::codex_gui_account_selection,
            codex_gui::account_selection::codex_gui_switch_account,
            codex_gui::model_settings::codex_gui_model_settings,
            codex_gui::queue_store::codex_gui_queue_read,
            codex_gui::queue_store::codex_gui_queue_save,
            codex_gui::context_settings::codex_gui_context_settings,
            codex_gui::context_settings::codex_gui_set_context_settings,
            codex_gui::model_context::codex_gui_model_context_settings,
            codex_gui::model_context::codex_gui_set_model_context,
            codex_gui::model_settings::codex_gui_set_model_settings,
            codex_gui::auto_switch_settings::codex_gui_auto_switch_settings,
            codex_gui::auto_switch_settings::codex_gui_set_auto_switch_settings,
            local_proxy::gui_images::codex_gui_image_settings,
            local_proxy::gui_images::codex_gui_set_image_account,
            local_proxy::gui_images::codex_gui_set_image_input_account,
            local_proxy::gui_images::codex_gui_image_input_models,
            local_proxy::gui_system_prompts::codex_gui_system_prompt_settings,
            local_proxy::gui_system_prompts::codex_gui_set_system_prompt_settings,
            gui_terminal::workspace::agent_hub_terminal,
            port_manager::list_port_owners,
            android_display::android_display,
            android_display::android_display_read,
            android_display::workspaces::android_workspace,
            port_manager::end_port_process,
            gui_terminal::workspace::agent_hub_peer_terminal,
            gui_terminal::codex_gui_terminal_open,
            gui_terminal::ssh::codex_gui_ssh_probe,
            gui_terminal::ssh::codex_gui_ssh_ensure_x11,
            gui_terminal::ssh::codex_gui_ssh_open,
            gui_terminal::ssh::codex_gui_ssh_command,
            gui_terminal::ssh::codex_gui_ssh_files,
            gui_terminal::ssh::codex_gui_ssh_monitor,
            gui_terminal::ssh_drop::codex_gui_ssh_drop_files,
            gui_terminal::codex_gui_terminal_command,
            gui_terminal::links::codex_gui_terminal_link,
            gui_terminal::links::resources::codex_gui_resource_open,
            gui_terminal::links::resources::codex_gui_resource_link,
            remote_chat::remote_chat_attach,
            remote_chat::remote_chat_send,
            remote_chat::packet_codec::remote_chat_packet_codec,
            remote_chat::crypto::remote_chat_crypto_keypair,
            remote_chat::crypto::remote_chat_crypto_open,
            remote_chat::crypto::remote_chat_crypto_batch,
            remote_chat::crypto::remote_chat_crypto_bulk_keys,
            remote_chat::crypto::remote_chat_crypto_close,
            remote_chat::bulk::remote_chat_bulk_send,
            remote_chat::identity::remote_chat_identity,
            #[cfg(target_os = "linux")]
            remote_chat::identity::prepare_chat_keyring,
            remote_chat::host_health::remote_chat_host_alive,
            remote_chat::remote_chat_ack,
            remote_chat::remote_chat_bulk_ack,
            remote_chat::remote_chat_reconnect,
            remote_chat::remote_chat_detach,
            remote_chat::traversal::remote_native_path_open,
            remote_chat::traversal::remote_native_path_send,
            remote_chat::traversal::remote_native_bulk_send,
            remote_chat::traversal::remote_native_bulk_receive,
            port_mapping::port_mapping_receiver,
            provider_browser::mappings::configure_browser_mappings,
            port_mapping::port_mapping_poll,
            port_mapping::port_mapping_socket,
            port_mapping::port_mapping_read,
            port_mapping::port_mapping_receive,
            remote_chat::traversal::remote_native_path_close,
            remote_chat::traversal::remote_native_media,
            remote_chat::p2p::agent_hub_p2p_settings,
            remote_chat::p2p::agent_hub_p2p_mappings,
            remote_chat::p2p::change_agent_hub_p2p,
            remote_chat::p2p::agent_hub_p2p_paths,
            codex_gui::clipboard_images::codex_gui_remote_clipboard_images,
            remote_chat::gui_remote_open,
            remote_chat::conversation_tools::gui_remote_conversation_attach,
            remote_chat::conversation_tools::gui_remote_conversation_dispatch,
            remote_chat::conversation_tools::gui_remote_conversation_result,
            remote_chat::gui_remote_file_open,
            remote_chat::gui_remote_send,
            remote_chat::client_bulk_send::gui_remote_bulk_send,
            remote_chat::gui_remote_ack,
            remote_chat::gui_remote_close,
            cloud::codex_gui_devices,
            cloud::cloud_device_action,
            cloud::sync_port_mappings,
            cloud::webhooks::cloud_webhooks,
            cloud::cloud_ssh_profiles,
            cloud::cloud_mailbox,
            cloud::cloud_mind_map,
            cloud::cloud_mind_map_files,
            cloud::cloud_mind_map_tree,
            cloud::cloud_mind_map_limits,
            cloud::cloud_note_directory,
            cloud::cloud_board_directory,
            cloud::cloud_workbook_directory,
            cloud::cloud_cancel_mail_attachment,
            cloud::cloud_cancel_mail_read,
            cloud::cloud_provider_market,
            cloud::cloud_install_market_provider,
            cloud::cloud_lounge_ticket,
            cloud::remote_assistance,
            codex_gui::releases::codex_gui_cli_status,
            codex_gui::releases::history::codex_gui_cli_versions,
            codex_gui::releases::updates::codex_gui_cli_set_policy,
            codex_service_status::get_codex_service_status,
            codex_gui::releases::codex_gui_cli_release,
            codex_gui::releases::updates::codex_gui_cli_check,
            codex_gui::releases::updates::codex_gui_cli_prepare,
            codex_gui::releases::codex_gui_cli_install,
            codex_gui::releases::manual::codex_gui_cli_manual_download,
            codex_gui::releases::manual::codex_gui_cli_import,
            codex_gui::codex_gui_request,
            codex_gui::remote_host::codex_gui_conversation_tool,
            codex_gui::web::codex_gui_watch,
            codex_gui::file_stream::bulk::codex_gui_file_bulk_read,
            codex_gui::file_stream::bulk_encrypted::codex_gui_file_bulk_sender_open,
            codex_gui::file_stream::bulk_encrypted::codex_gui_file_bulk_sender_read,
            codex_gui::file_stream::bulk_send::codex_gui_file_bulk_sender_send,
            native_rtc::native_rtc_open,
            native_rtc::native_rtc_operation,
            native_rtc::native_rtc_poll,
            native_rtc::native_rtc_receive,
            native_rtc::native_rtc_send,
            native_rtc::native_rtc_close,
            codex_gui::codex_gui_respond,
            codex_gui::git::codex_gui_git,
            codex_gui::git::tool::codex_gui_git_tool,
            codex_gui::file_actions::codex_gui_file_applications,
            codex_gui::file_actions::codex_gui_file_action,
            codex_gui::file_preview::codex_gui_open_file_preview,
            codex_gui::file_preview::codex_gui_close_file_preview,
            codex_gui::file_preview::codex_gui_file_preview_host,
            codex_gui::file_preview::website::codex_gui_sync_website_preview,
            desktop_open::take_desktop_open,
            desktop_open::read_desktop_open_file,
            default_browser::is_default_browser,
            default_browser::request_default_browser,
            provider_browser::provider_browser_sync,
            provider_browser::tab_windows::browser_move_tab,
            provider_browser::tab_windows::browser_position_tab_window,
            provider_browser::tab_windows::browser_tab_drag_visibility,
            provider_browser::downloads::browser_downloads,
            provider_browser::downloads::browser_download_action,
            browser_home::browser_home_cached,
            browser_home::browser_home_check,
            provider_browser::preview::provider_browser_preview,
            provider_browser::annotation::browser_annotation_menu,
            provider_browser::tab_memory::browser_tab_memory,
            provider_browser::overlays::browser_overlay_prepare,
            provider_browser::overlays::browser_overlay_place,
            provider_browser::overlays::browser_overlay_focus,
            provider_browser::inspector::browser_inspector,
            provider_browser::provider_browser_action,
            provider_browser::zoom::browser_set_zoom,
            provider_browser::passwords::provider_browser_password,
            provider_browser::data::provider_browser_clear_data,
            provider_browser::vault_key::browser_vault_key,
            provider_browser::provider_browser_close,
            provider_browser::automation::codex_gui_browser,
            provider_browser::automation::codex_gui_browser_place,
            provider_browser::automation::manual::provider_browser_interact,
            provider_browser::extensions::panel::browser_extension_panel_place,
            codex_gui::file_preview::website::codex_gui_close_website_preview,
            codex_gui::undo::codex_gui_undo,
            codex_gui::deletion::codex_gui_delete_thread,
            codex_gui::usage::codex_gui_usage_summary,
            local_proxy::gui_runtime::codex_gui_request_settings,
            local_proxy::gui_runtime::codex_gui_set_request_speed,
            commands::get_app_info,
            remoteai_home::remoteai_home_location,
            remoteai_home::migrate_remoteai_home,
            remoteai_home::clean_previous_remoteai_home,
            storage_cleanup::scan_storage_cleanup,
            storage_cleanup::clean_storage_cleanup,
            local_proxy::history_cleanup::scan_proxy_history_cleanup,
            local_proxy::history_cleanup::clean_proxy_history,
            ccs_import::take_ccswitch_import_request,
            ccs_import::cancel_ccswitch_provider_import,
            ccs_import::confirm_ccswitch_provider_import,
            commands::open_managed_folder,
            codex_home::set_codex_homes,
            codex_home::location::agent_hub_home,
            codex_home::location::change_agent_hub_home,
            commands::list_accounts,
            commands::copy_account_auth_json,
            commands::import_auth_file,
            commands::import_account_json_file,
            commands::import_account_json_text,
            commands::import_account_json_from_clipboard,
            commands::import_compatible_json_file,
            commands::import_sub2api_json_file,
            account_archive::export_accounts_archive,
            account_archive::import_accounts_archive,
            commands::switch_account_and_restart_chatgpt,
            commands::deactivate_account_and_restart_chatgpt,
            commands::set_account_auto_switch_enabled,
            commands::set_account_auto_switch_priority,
            commands::set_account_auto_switch_threshold,
            commands::set_account_group,
            commands::set_account_groups,
            commands::set_auto_disable_status_codes,
            commands::update_account_note,
            commands::delete_account,
            commands::refresh_usage,
            official_models::refresh_official_model_catalog,
            official_models::read_admin_model_names,
            commands::consume_account_quota,
            quota_window_sync::set_quota_window_sync_enabled,
            commands::fetch_reset_credits,
            commands::consume_reset_credit,
            commands::restart_chatgpt,
            commands::launch_chatgpt,
            chatgpt_launch::get_chatgpt_launch_path,
            chatgpt_launch::set_chatgpt_launch_path,
            chatgpt_package::installed_chatgpt_package,
            codex_connection::get_codex_connection_status,
            codex_connection::connect_codex,
            codex_notification::sync_codex_notification,
            error_logs::list_error_logs,
            error_logs::clear_error_logs,
            error_logs::record_toast_log,
            codex_usage_cost_rates::set_codex_usage_cost_rates,
            claude_code::set_claude_code_write_target,
            third_party_apps::set_third_party_app_write_settings,
            claude_code::launch_claude_code,
            claude_code::restart_claude_code,
            open_code::launch_open_code,
            open_code::restart_open_code,
            commands::restore_non_proxy_conversations,
            conversation_hub::browse_codex_threads,
            conversation_hub::synchronization::codex_conversation_sync,
            conversation_hub::synchronization::native::codex_conversation_sync_native_start,
            conversation_hub::synchronization::native::bridge::codex_conversation_sync_native_bridge,
            conversation_hub::synchronization::native::codex_conversation_sync_native_poll,
            conversation_hub::synchronization::native::progress::codex_conversation_sync_native_watch,
            conversation_hub::synchronization::native::progress::codex_conversation_sync_native_confirm,
            conversation_hub::synchronization::native::codex_conversation_sync_native_close,
            conversation_hub::measure_codex_thread_tokens,
            conversation_hub::discard_codex_threads,
            conversation_hub::browse_codex_thread_bin,
            conversation_hub::recover_codex_threads,
            conversation_hub::purge_codex_threads,
            conversation_hub::empty_codex_thread_bin,
            conversation_hub::inspect_codex_thread_export,
            conversation_hub::pack_codex_threads,
            conversation_hub::inspect_codex_thread_import,
            conversation_hub::unpack_codex_threads,
            conversation_hub::migrate_codex_threads,
            conversation_hub::home_migration::migrate_codex_threads_to_home,
            conversation_hub::reconcile_codex_thread_visibility,
            conversation_hub::rebuild_codex_thread_index,
            conversation_hub::open_codex_thread_file,
            dream_skin::get_dream_skin_status,
            dream_skin::get_dream_skin_resources_status,
            dream_skin::retry_dream_skin_resources,
            dream_skin::install_dream_skin,
            dream_skin::apply_dream_skin_theme,
            dream_skin::import_dream_skin_image,
            dream_skin::save_dream_skin_theme,
            dream_skin::delete_dream_skin_themes,
            dream_skin::set_dream_skin_appearance,
            dream_skin::set_dream_skin_overlay_opacity,
            dream_skin::set_dream_skin_paused,
            dream_skin::reapply_dream_skin,
            dream_skin::verify_dream_skin,
            dream_skin::restore_dream_skin,
            dream_skin::open_dream_skin_folder,
            dream_skin::get_dream_skin_theme_preview,
            dream_skin::get_dream_skin_market,
            dream_skin::install_dream_skin_market_theme,
            dream_skin::get_dream_skin_community_page,
            dream_skin::install_dream_skin_community_theme,
            providers::list_providers,
            providers::save_provider,
            provider_connectivity::test_provider_connectivity,
            model_fingerprint::detect_provider_model_fingerprint,
            model_fingerprint::detect_official_account_model_fingerprint,
            antigravity_provider::fetch_antigravity_models,
            claude_code_provider::fetch_claude_code_models,
            grok_provider::fetch_grok_models,
            preset_provider::fetch_preset_models,
            provider_models::fetch_relay_models,
            provider_platform::detect_relay_platform,
            providers::fetch_deepseek_models,
            providers::query_provider_balance,
            providers::query_provider_usage,
            providers::switch_provider,
            providers::switch_provider_group,
            providers::switch_provider_model,
            providers::set_provider_model_control,
            providers::set_provider_group,
            providers::set_provider_groups,
            providers::set_provider_auto_switch_enabled,
            providers::repair_codex_config,
            codex_settings::commands::read_codex_config_document,
            codex_settings::commands::validate_codex_config_document,
            codex_settings::commands::save_codex_config_document,
            codex_settings::commands::patch_codex_config_document,
            providers::disable_provider,
            providers::delete_provider,
            aggregate_api::list_aggregate_apis,
            aggregate_api::save_aggregate_api,
            aggregate_api::delete_aggregate_api,
            aggregate_api::switch_aggregate_api,
            local_proxy::get_local_proxy_status,
            local_proxy::endpoints::list_local_proxy_ipv4_addresses,
            local_proxy::set_local_proxy_service_tier,
            local_proxy::set_gpt_5_6_sol_context_window,
            local_proxy::get_official_model_context_settings,
            local_proxy::set_official_model_context_window,
            local_proxy::set_upstream_429_retry_timeout,
            local_proxy::transport_settings::set_proxy_transport,
            local_proxy::official_image_settings::proxy_image_reuse,
            local_proxy::official_image_settings::set_proxy_image_reuse,
            local_proxy::websocket_settings::proxy_websockets,
            local_proxy::websocket_settings::set_proxy_websockets,
            local_proxy::websocket_settings::agent_hub_websocket_idle_minutes,
            local_proxy::websocket_settings::set_agent_hub_websocket_idle_minutes,
            local_proxy::sse_idle_timeout::set_sse_idle_timeout,
            local_proxy::response_header_timeout::set_response_header_timeout,
            local_proxy::list_proxy_sessions,
            local_proxy::list_proxy_session_requests,
            local_proxy::get_proxy_session_headers,
            local_proxy::get_proxy_conversation_attachment,
            local_proxy::get_recent_proxy_session_latency,
            local_proxy::session_metrics::get_proxy_session_metrics,
            local_proxy::export_diagnostic_logs,
            local_proxy::list_token_usage_entries,
            local_proxy::list_token_usage_entries_since,
            local_proxy::list_daily_token_usage,
            local_proxy::list_account_token_usage,
            local_proxy::list_token_usage_breakdown,
            account_quota_history::list_account_quota_history,
            cloud::get_official_usage_summary,
            local_proxy::list_provider_token_usage,
            local_proxy::show_token_usage_window,
            local_proxy::start_local_proxy,
            local_proxy::stop_local_proxy,
            local_proxy::stop_local_proxy_without_migrating,
            local_proxy::set_auto_switch_on_quota_exhaustion,
            local_proxy::get_auto_reset_settings,
            local_proxy::set_auto_reset_settings,
            local_proxy::set_concurrent_account_routing_enabled,
            local_proxy::set_custom_auto_switch_priority_enabled,
            local_proxy::set_custom_auto_switch_threshold_enabled,
            local_proxy::set_global_auto_switch_threshold,
            local_proxy::set_auto_disable_unreachable_accounts,
            local_proxy::set_system_prompt_filter_enabled,
            local_proxy::set_system_prompt_filter_rules,
            local_proxy::set_system_prompt_injection_enabled,
            local_proxy::set_system_prompt_injection_prompts,
            local_proxy::set_image_generation_account,
            local_proxy::set_image_model_target,
            local_proxy::set_local_proxy_openai_auth_account,
            local_proxy::set_local_proxy_listen_on_all_interfaces,
            local_proxy::copy_local_proxy_lan_api_key,
            local_proxy::lan_keys::commands::list_local_proxy_lan_api_keys,
            local_proxy::lan_keys::commands::save_local_proxy_lan_api_key,
            local_proxy::lan_keys::commands::delete_local_proxy_lan_api_key,
            floating_bubble::get_app_settings,
            autostart::set_launch_at_startup,
            main_window::set_close_to_tray,
            client_integration::set_non_proxy_enhancements,
            floating_bubble::set_floating_bubble,
            quota_display::get_quota_display_status,
            quota_display::set_quota_display_all_accounts,
            task_pet::set_task_pet_open,
            task_pet::resize_task_pet_window,
            #[cfg(windows)]
            task_pet::set_task_pet_hit_region,
            task_pet::drag_task_pet_window,
            task_pet::focus_task_pet_main,
            floating_bubble::set_privacy_mode,
            floating_bubble::set_hide_account_notes,
            floating_bubble::set_show_usage_network_errors,
            floating_bubble::set_token_usage_preferences,
            floating_bubble::set_bubble_reset_display,
            floating_bubble::set_bubble_style,
            floating_bubble::set_theme_color,
            floating_bubble::set_app_language,
            network_proxy::set_network_proxy,
            web_server::set_web_proxy_port,
            web_server::set_web_proxy_listen_on_all_interfaces,
            web_server::copy_web_proxy_lan_api_key,
            floating_bubble::resize_floating_bubble,
            floating_bubble::resize_floating_usage_window,
            floating_bubble::drag_floating_bubble,
            floating_bubble::show_floating_bubble_menu,
            floating_bubble::show_dashboard_from_bubble,
            oauth::start_login,
            web_session_login::start_web_session_login,
            cloud::get_cloud_auth_state,
            cloud::get_cloud_client_updates,
            cloud::set_cloud_screen_power_watch,
            gui_tool_watch::set_gui_tool_watch,
            usage_subscription::set_usage_subscription,
            cloud::get_saved_cloud_login,
            cloud::fetch_cloud_announcement,
            cloud::fetch_browser_extension_market,
            cloud::fetch_cloud_title_settings,
            cloud::fetch_cloud_home_presets,
            cloud::fetch_cloud_currency_rates,
            cloud::fetch_cloud_token_cost_presets,
            cloud::fetch_cloud_faqs,
            cloud::fetch_cloud_notifications,
            cloud::report_announcement_click,
            cloud::report_discovery_click,
            cloud::submit_feedback,
            cloud::report_first_installation,
            cloud::report_device_activity,
            cloud::report_base_url_change,
            cloud::set_cloud_base_url,
            cloud::cloud_login,
            cloud::cloud_request_registration_code,
            cloud::cloud_register,
            cloud::cloud_change_password,
            cloud::cloud_logout,
            cloud::cloud_push_accounts,
            cloud::cloud_push_account,
            cloud::cloud_pull_account,
            cloud::cloud_push_providers,
            cloud::cloud_push_provider,
            cloud::cloud_delete_account,
            cloud::cloud_list_deleted_accounts,
            cloud::cloud_restore_deleted_account,
            cloud::cloud_list_deleted_providers,
            cloud::cloud_restore_deleted_provider,
            cloud::cloud_delete_provider,
            cloud::cloud_sync_accounts,
            cloud::cloud_sync_totp,
            cloud::cloud_pull_totp,
            totp_qr::decode_totp_qr_image,
            skills_market::list_market_skills,
            chrome_plugin::commands::chrome_plugin_status,
            chrome_plugin::commands::chrome_plugin_action,
            computer_use::commands::computer_use_status,
            computer_use::commands::computer_use_action,
            computer_use::commands::computer_use_request_permission,
            remote_command::commands::remote_command_status,
            remote_command::commands::remote_command_action,
            remote_command::agent_hub::agent_hub_local_agents,
            remote_command::agent_hub::agent_hub_run_command,
            remote_command::agent_hub::agent_hub_stage_command,
            remote_command::agent_hub::agent_hub_discard_command,
            remote_command::project::agent_project_identity,
            remote_command::project::agent_project_tool,
            remote_command::cua::host::remote_cua_tool,
            remote_command::cua::host::remote_cua_close,
            skills_market::upload_market_skill,
            skills_market::install_market_skill,
            skills_market::remove_market_skill,
            skills_market::set_market_skill_enabled,
            prompt_plugins::list_prompt_plugins,
            prompt_plugins::publish_prompt_plugin,
            prompt_plugins::install_prompt_plugin,
            prompt_plugins::remove_prompt_plugin,
            prompt_plugins::set_prompt_plugin_enabled,
            official_plugins::list_official_plugins,
            official_plugins::install_official_plugin,
            official_plugins::remove_official_plugin,
            official_plugins::set_official_plugin_enabled,
        ])
        .build(context)
        .unwrap_or_else(|error| {
            eprintln!("failed to start Remote AI: {error}");
            std::process::exit(1);
        })
        .run(|app, event| {
            codex_gui::dropped_files::handle_run_event(app, &event);
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                desktop_open::opened(app, urls);
            }
            #[cfg(target_os = "macos")]
            if matches!(event, tauri::RunEvent::Reopen { .. }) {
                system_tray::show_dashboard(app);
            }
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                if gui_terminal::defer_exit(app, &api) {
                    return;
                }
                codex_gui::shutdown(app);
                codex_gui::web::stop_observers(app);
                cloud::stop_client_updates(app);
                floating_bubble::shutdown(app);
                web_server::shutdown();
                // Window move/resize events keep this cache current. Reading the
                // native window again while macOS is tearing it down can return a
                // transient, much smaller frame and corrupt the persisted size.
                if let Err(error) = main_window::save_cached(app) {
                    eprintln!("failed to save main window state before exit: {error}");
                }
            }
        });
}
