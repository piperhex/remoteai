use super::Failure;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

// Leave room for the MCP and transport envelopes. Even a relay supports 8 MiB.
const MAX_ARGUMENTS: usize = 24 * 1024;
const MAX_RESPONSE: usize = 7 * 1024 * 1024;
const MAX_STEPS: usize = 32;
const DEFAULT_IMAGE_DIMENSION: u32 = 1600;
const READ: &[&str] = &[
    "list_apps",
    "list_windows",
    "get_window_state",
    "get_desktop_state",
    "get_accessibility_tree",
    "get_screen_size",
    "get_cursor_position",
    "check_permissions",
    "get_session_state",
    "get_guide",
    "verify_state",
    "zoom",
    "end_session",
];
const INPUT: &[&str] = &[
    "click",
    "double_click",
    "right_click",
    "drag",
    "scroll",
    "move_cursor",
    "press_key",
    "hotkey",
    "type_text",
    "set_value",
];
const OTHER: &[&str] = &[
    "bring_to_front",
    "set_window_frame",
    "invoke_menu",
    "launch_app",
    "run_steps",
];

pub(super) fn supported(name: &str) -> bool {
    READ.contains(&name) || INPUT.contains(&name) || OTHER.contains(&name)
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Call {
    pub device_id: String,
    pub tool: String,
    #[serde(default = "empty")]
    pub arguments: Value,
}

fn empty() -> Value {
    json!({})
}

impl Call {
    pub fn parse(value: Value) -> Result<Self, Failure> {
        let call: Self = serde_json::from_value(value).map_err(|_| Failure::Invalid)?;
        call.validate()?;
        Ok(call)
    }

    pub fn validate(&self) -> Result<Uuid, Failure> {
        let id = Uuid::parse_str(&self.device_id).map_err(|_| Failure::Invalid)?;
        let args = self.arguments.as_object().ok_or(Failure::Invalid)?;
        if id.is_nil()
            || id.to_string() != self.device_id
            || self.arguments.to_string().len() > MAX_ARGUMENTS
            || !safe_fields(&self.arguments)
        {
            return Err(Failure::Invalid);
        }
        let valid = match self.tool.as_str() {
            "list_tools" => {
                args.is_empty()
                    || (args.len() == 1
                        && args
                            .get("tool")
                            .and_then(Value::as_str)
                            .is_some_and(supported))
            }
            "launch_app" => {
                args.len() == 1
                    && args.iter().all(|(key, value)| {
                        matches!(key.as_str(), "launch_path" | "bundle_id")
                            && value.as_str().is_some_and(|id| !id.trim().is_empty())
                    })
            }
            "run_steps" => valid_steps(&self.arguments),
            "check_permissions" => {
                args.is_empty() || (args.len() == 1 && self.arguments["prompt"] == false)
            }
            "end_session" => args.is_empty(),
            tool => supported(tool),
        };
        valid.then_some(id).ok_or(Failure::Invalid)
    }

    pub fn needs_view(&self) -> bool {
        INPUT.contains(&self.tool.as_str())
            || matches!(
                self.tool.as_str(),
                "run_steps" | "invoke_menu" | "bring_to_front" | "set_window_frame"
            )
    }

    pub fn driver_arguments(&self) -> Value {
        let mut arguments = self.arguments.clone();
        if self.tool == "check_permissions" {
            arguments["prompt"] = json!(false);
        }
        if matches!(self.tool.as_str(), "get_desktop_state" | "get_window_state")
            && self.arguments.get("max_image_dimension").is_none()
            && self.arguments.get("max_dimension").is_none()
        {
            arguments["max_image_dimension"] = json!(DEFAULT_IMAGE_DIMENSION);
        }
        arguments
    }
}

// The driver accepts nested capture settings in run_steps.observe. No call may choose a file,
// a different transport session or another computer, even several levels down.
fn safe_fields(value: &Value) -> bool {
    match value {
        Value::Object(fields) => fields.iter().all(|(key, value)| {
            !matches!(
                key.as_str(),
                "session"
                    | "session_id"
                    | "deviceId"
                    | "device_id"
                    | "screenshot_out_file"
                    | "debug_image_out"
                    | "image_path"
                    | "file_path"
                    | "output_path"
                    | "out_file"
                    | "permission_mode"
            ) && safe_fields(value)
        }),
        Value::Array(values) => values.iter().all(safe_fields),
        _ => true,
    }
}

fn valid_steps(args: &Value) -> bool {
    let Some(steps) = args["steps"].as_array() else {
        return false;
    };
    args["pid"].is_u64()
        && args["window_id"].is_u64()
        && args
            .get("foreground_fallback")
            .is_none_or(|value| value == false)
        && args.get("observe").is_none_or(Value::is_object)
        && (1..=MAX_STEPS).contains(&steps.len())
        && steps.iter().all(|step| {
            let Some(fields) = step.as_object() else {
                return false;
            };
            if step.get("expect").is_some_and(|value| !value.is_array())
                || step.get("wait_for").is_some_and(|value| !value.is_object())
                || fields.keys().any(|key| {
                    !matches!(
                        key.as_str(),
                        "tool" | "args" | "expect" | "wait_for" | "timeout_ms"
                    )
                })
            {
                return false;
            }
            match step.get("tool") {
                Some(tool) => {
                    tool.as_str().is_some_and(|name| INPUT.contains(&name))
                        && step.get("args").is_none_or(Value::is_object)
                }
                None => {
                    (step["wait_for"].is_object() || step["expect"].is_array())
                        && step.get("args").is_none()
                }
            }
        })
}

pub(super) fn describe(tools: &[Value], arguments: &Value) -> Result<Value, Failure> {
    let names = tools
        .iter()
        .filter_map(|t| t["name"].as_str())
        .filter(|n| supported(n));
    let Some(name) = arguments["tool"].as_str() else {
        return Ok(json!({"tools":names.collect::<Vec<_>>()}));
    };
    let tool = tools
        .iter()
        .find(|tool| tool["name"] == name && supported(name))
        .ok_or(Failure::Unsupported)?;
    let mut schema = tool["parameters"].clone();
    if let Some(fields) = schema.get_mut("properties").and_then(Value::as_object_mut) {
        fields.retain(|key, _| match (name, key.as_str()) {
            (_, "session" | "screenshot_out_file" | "debug_image_out") => false,
            ("check_permissions", _) => false,
            ("launch_app", field) => matches!(field, "launch_path" | "bundle_id"),
            ("run_steps", "app" | "window" | "foreground_fallback") => false,
            _ => true,
        });
        if name == "run_steps" {
            if let Some(steps) = fields.get_mut("steps").and_then(Value::as_object_mut) {
                steps.insert("maxItems".into(), json!(MAX_STEPS));
            }
        }
    }
    if name == "run_steps" {
        schema["required"] = json!(["pid", "window_id", "steps"]);
    }
    Ok(json!({"name":name,"inputSchema":schema}))
}

pub(super) fn text(value: Value) -> Value {
    json!({"isError":false,"content":[{"type":"text","text":value.to_string()}]})
}

/// Forward MCP image blocks, never turn a screenshot into a text representation of base64.
pub(super) fn result(mut value: Value) -> Result<Value, Failure> {
    if value.get("isError").is_some_and(|flag| !flag.is_boolean())
        || value
            .get("structuredContent")
            .is_some_and(|data| !data.is_object())
    {
        return Err(Failure::Unknown);
    }
    let content = value
        .get_mut("content")
        .and_then(Value::as_array_mut)
        .ok_or(Failure::Unknown)?;
    for block in content {
        let valid = match block["type"].as_str() {
            Some("text") => block["text"].is_string(),
            Some("image") => {
                matches!(
                    block["mimeType"].as_str(),
                    Some("image/png" | "image/jpeg" | "image/webp")
                ) && block["data"].as_str().is_some_and(|data| !data.is_empty())
            }
            _ => false,
        };
        if !valid {
            return Err(Failure::Unknown);
        }
        block
            .as_object_mut()
            .ok_or(Failure::Unknown)?
            .retain(|key, _| matches!(key.as_str(), "type" | "text" | "mimeType" | "data"));
    }
    value
        .as_object_mut()
        .ok_or(Failure::Unknown)?
        .retain(|key, _| matches!(key.as_str(), "isError" | "content" | "structuredContent"));
    if value.to_string().len() > MAX_RESPONSE {
        return Err(Failure::TooLarge);
    }
    Ok(value)
}
