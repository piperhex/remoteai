//! Only the most recently inspected target can receive input. The driver still checks
//! element indices, capture IDs, window ownership and platform permissions at dispatch.
use super::Call;
use serde_json::Value;

#[derive(Default)]
pub(super) enum View {
    #[default]
    None,
    Desktop,
    Window {
        pid: u64,
        window: u64,
        snapshot: Option<String>,
        pixels: bool,
    },
}

impl View {
    pub fn allows(&self, call: &Call) -> bool {
        if !call.needs_view() {
            return true;
        }
        let args = &call.arguments;
        if call.tool == "run_steps" {
            // Fix the batch to one window. A selector must never pick another app by name.
            return matches!(self, Self::Window { .. })
                && self.matches(args, false)
                && args["steps"].as_array().is_some_and(|steps| {
                    steps.iter().all(|step| {
                        self.matches(&step["args"], true)
                            && self.matches(&step["wait_for"], true)
                            && step["expect"].as_array().is_none_or(|checks| {
                                checks.iter().all(|check| self.matches(check, true))
                            })
                    })
                })
                && self.matches(&args["observe"], true);
        }
        self.matches(args, false)
    }

    fn matches(&self, args: &Value, inherited: bool) -> bool {
        let target = &args["target"];
        if args.get("app").is_some() || args.get("window").is_some() {
            return false;
        }
        match self {
            Self::None => false,
            Self::Desktop => {
                (args["scope"] == "desktop" || target["kind"] == "desktop")
                    && args.get("scope").is_none_or(|scope| scope == "desktop")
                    && args
                        .get("target")
                        .is_none_or(|t| t["kind"] == "desktop" && t["display_id"] == "primary")
                    && [args, target]
                        .iter()
                        .all(|t| t.get("pid").is_none() && t.get("window_id").is_none())
                    && args.get("element_token").is_none()
            }
            Self::Window {
                pid,
                window,
                snapshot,
                pixels,
            } => {
                if args.get("scope").is_some_and(|scope| scope != "window")
                    || args.get("target").is_some_and(|t| {
                        t["kind"] != "window" || t["pid"] != *pid || t["window_id"] != *window
                    })
                    || args.get("pid").is_some_and(|p| p != pid)
                    || args.get("window_id").is_some_and(|w| w != window)
                    || (!pixels
                        && ["x", "y", "from_x", "from_y"]
                            .iter()
                            .any(|key| args.get(*key).is_some()))
                {
                    return false;
                }
                if let Some(token) = args.get("element_token") {
                    return token
                        .as_str()
                        .and_then(|s| s.split_once(':'))
                        .is_some_and(|(id, _)| Some(id) == snapshot.as_deref());
                }
                inherited
                    || target.is_object()
                    || (args["pid"] == *pid && args["window_id"] == *window)
            }
        }
    }

    pub fn observe(&mut self, call: &Call, result: &Value) {
        let args = &call.arguments;
        let data = &result["structuredContent"];
        let has_image = result["content"]
            .as_array()
            .is_some_and(|blocks| blocks.iter().any(|b| b["type"] == "image"));
        if result["isError"] == true {
            *self = Self::None;
            return;
        }
        let (state, options) = match call.tool.as_str() {
            "get_desktop_state" => {
                *self = if has_image { Self::Desktop } else { Self::None };
                return;
            }
            "get_window_state" => (data, args),
            "run_steps" if data.get("observation").is_some() => {
                (&data["observation"]["state"], &args["observe"])
            }
            "launch_app" | "set_window_frame" | "end_session" => {
                *self = Self::None;
                return;
            }
            _ => return,
        };
        let previous = std::mem::take(self);
        let (Some(pid), Some(window)) = (args["pid"].as_u64(), args["window_id"].as_u64()) else {
            return;
        };
        if state["pid"] != pid
            || state["window_id"] != window
            || options["display_only"] == true
            || state["degraded_reason"] == "screen_locked"
        {
            return;
        }
        let mut snapshot = state["snapshot_id"].as_str().map(String::from);
        if options["include_accessibility_tree"] == false && snapshot.is_none() {
            if let Self::Window {
                pid: p,
                window: w,
                snapshot: old,
                ..
            } = previous
            {
                if (p, w) == (pid, window) {
                    snapshot = old;
                }
            }
        }
        if has_image || snapshot.is_some() {
            *self = Self::Window {
                pid,
                window,
                snapshot,
                pixels: has_image,
            };
        }
    }
}
