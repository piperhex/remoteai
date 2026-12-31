//! Translate only schema nodes, never user property names or examples. The managed
//! protocol has one type, a string enum and no uniqueItems. Recheck every changed
//! declaration against the original JSON Schema before exposing a tool call.
use super::BridgeError;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{collections::HashMap, sync::Arc};

#[cfg(test)]
#[path = "managed_schema_tests.rs"]
mod tests;

#[derive(Clone, Default)]
pub(super) struct Checks(HashMap<String, Arc<jsonschema::Validator>>);

#[derive(Debug, thiserror::Error, PartialEq)]
pub(super) enum InvalidSchema {
    #[error("empty_constraint")]
    Empty,
    #[error("unsupported_constraint")]
    Unsupported,
}

type Fields = Map<String, Value>;
type Result<T> = std::result::Result<T, InvalidSchema>;

impl Checks {
    pub(super) fn prepare(&mut self, declaration: &mut Value) -> Result<()> {
        let Some(original) = declaration
            .as_object_mut()
            .and_then(|fields| fields.remove("parametersJsonSchema"))
        else {
            return Ok(());
        };
        let mut native = original.clone();
        adapt(&mut native)?;
        if native != original {
            let name = declaration["name"]
                .as_str()
                .ok_or(InvalidSchema::Unsupported)?;
            // No HTTP or file resolvers. Unsupported references and patterns must
            // fail before contacting the model, not after it has produced a call.
            let validator = jsonschema::options()
                .with_pattern_options(jsonschema::PatternOptions::regex())
                .build(&original)
                .map_err(|_| InvalidSchema::Unsupported)?;
            self.0.insert(name.to_owned(), Arc::new(validator));
        }
        declaration["parameters"] = native;
        Ok(())
    }

    pub(super) fn validate(
        &self,
        name: &str,
        args: &Value,
    ) -> std::result::Result<(), BridgeError> {
        if self
            .0
            .get(name)
            .is_some_and(|validator| !validator.is_valid(args))
        {
            return Err(BridgeError::RejectedToolArguments);
        }
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    String,
    Number,
    Integer,
    Boolean,
    Object,
    Array,
    Null,
}

impl Kind {
    fn of(value: &Value) -> Self {
        match value {
            Value::String(_) => Self::String,
            Value::Number(n)
                if n.is_i64() || n.is_u64() || n.as_f64().is_some_and(|v| v.fract() == 0.0) =>
            {
                Self::Integer
            }
            Value::Number(_) => Self::Number,
            Value::Bool(_) => Self::Boolean,
            Value::Object(_) => Self::Object,
            Value::Array(_) => Self::Array,
            Value::Null => Self::Null,
        }
    }

    fn allowed(self, types: &[Self]) -> bool {
        types.is_empty()
            || types.contains(&self)
            || (self == Self::Integer && types.contains(&Self::Number))
    }
}

fn kinds(obj: &mut Fields, parent: &[Kind]) -> Result<Vec<Kind>> {
    let Some(value) = obj.remove("type") else {
        return Ok(parent.to_vec());
    };
    let types = match value {
        Value::Array(values) => values,
        single => vec![single],
    };
    let mut common = Vec::new();
    for value in types {
        let mut kind: Kind =
            serde_json::from_value(value).map_err(|_| InvalidSchema::Unsupported)?;
        if kind == Kind::Number && !kind.allowed(parent) && parent.contains(&Kind::Integer) {
            kind = Kind::Integer;
        }
        if kind.allowed(parent) && !common.contains(&kind) {
            common.push(kind);
        }
    }
    if common.is_empty() {
        return Err(InvalidSchema::Empty);
    }
    Ok(common)
}

fn restrict_values(obj: &mut Fields, types: &mut Vec<Kind>) -> Result<()> {
    let mut values = match (obj.remove("enum"), obj.remove("const")) {
        (None, None) => return Ok(()),
        (None, Some(value)) => vec![value],
        (Some(Value::Array(values)), Some(value)) => {
            let allowed = jsonschema::validator_for(&json!({"enum":values}))
                .map_err(|_| InvalidSchema::Unsupported)?;
            if !allowed.is_valid(&value) {
                return Err(InvalidSchema::Empty);
            }
            vec![value]
        }
        (Some(Value::Array(values)), None) => values,
        _ => return Err(InvalidSchema::Unsupported),
    };
    values.retain(|value| Kind::of(value).allowed(types));
    if values.is_empty() {
        return Err(InvalidSchema::Empty);
    }
    types.clear();
    for kind in values.iter().map(Kind::of) {
        if !types.contains(&kind) {
            types.push(kind);
        }
    }
    if types.as_slice() == [Kind::String] {
        obj.insert("enum".into(), Value::Array(values));
    } else if let [number @ Value::Number(_)] = values.as_slice() {
        restrict_number(obj, number)?;
    }
    Ok(())
}

fn restrict_number(obj: &mut Fields, number: &Value) -> Result<()> {
    let bounds: Fields = [
        "minimum",
        "maximum",
        "exclusiveMinimum",
        "exclusiveMaximum",
        "multipleOf",
    ]
    .into_iter()
    .filter_map(|key| obj.get(key).map(|value| (key.to_owned(), value.clone())))
    .collect();
    if !bounds.is_empty() {
        let allowed = jsonschema::validator_for(&Value::Object(bounds))
            .map_err(|_| InvalidSchema::Unsupported)?;
        if !allowed.is_valid(number) {
            return Err(InvalidSchema::Empty);
        }
    }
    obj.insert("minimum".into(), number.clone());
    obj.insert("maximum".into(), number.clone());
    Ok(())
}

fn set_types(obj: &mut Fields, mut types: Vec<Kind>) {
    if types.is_empty() {
        return;
    }
    if types.len() > 1 && types.contains(&Kind::Null) {
        types.retain(|kind| *kind != Kind::Null);
        obj.insert("nullable".into(), json!(true));
    }
    if types.len() == 1 {
        obj.insert("type".into(), json!(types[0]));
    } else {
        let variants = types.into_iter().map(|t| json!({"type":t})).collect();
        obj.insert("anyOf".into(), Value::Array(variants));
    }
}

// A sibling type and anyOf both apply. Push the allowed types into each branch
// instead of overwriting either constraint or multiplying nested alternatives.
fn intersect_any_of(branches: Value, types: &[Kind]) -> Result<Value> {
    let Value::Array(branches) = branches else {
        return Err(InvalidSchema::Unsupported);
    };
    let mut kept = Vec::with_capacity(branches.len());
    for mut branch in branches {
        match adapt_restricted(&mut branch, types) {
            Ok(()) => kept.push(branch),
            Err(InvalidSchema::Empty) => continue,
            Err(error) => return Err(error),
        }
    }
    if kept.is_empty() {
        return Err(InvalidSchema::Empty);
    }
    Ok(Value::Array(kept))
}

pub(super) fn adapt(schema: &mut Value) -> Result<()> {
    adapt_restricted(schema, &[])
}

fn adapt_restricted(schema: &mut Value, parent: &[Kind]) -> Result<()> {
    if *schema == false {
        return Err(InvalidSchema::Empty);
    }
    if *schema == true {
        *schema = json!({});
    }
    let obj = schema.as_object_mut().ok_or(InvalidSchema::Unsupported)?;
    obj.remove("uniqueItems");
    let mut types = kinds(obj, parent)?;
    restrict_values(obj, &mut types)?;
    if let Some(branches) = obj.remove("anyOf") {
        obj.insert("anyOf".into(), intersect_any_of(branches, &types)?);
    } else {
        set_types(obj, types);
    }
    for key in ["properties", "defs", "$defs", "patternProperties"] {
        if let Some(fields) = obj.get_mut(key).and_then(Value::as_object_mut) {
            for child in fields.values_mut() {
                adapt(child)?;
            }
        }
    }
    for key in ["allOf", "prefixItems"] {
        for child in obj
            .get_mut(key)
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
        {
            adapt(child)?;
        }
    }
    for key in ["items", "additionalProperties"] {
        if let Some(child) = obj.get_mut(key).filter(|v| v.is_object()) {
            adapt(child)?;
        }
    }
    adapt_exclusions(obj)
}

// A wider alternative can accidentally exclude valid input under negation or
// exclusive choice. Enforce the original exclusion in Checks in that case.
fn adapt_exclusions(obj: &mut Fields) -> Result<()> {
    if let Some(child) = obj.remove("not") {
        let mut projected = child.clone();
        match adapt(&mut projected) {
            Ok(()) if projected == child => {
                obj.insert("not".into(), child);
            }
            Ok(()) | Err(InvalidSchema::Empty) => {}
            Err(error) => return Err(error),
        }
    }
    if let Some(branches) = obj.remove("oneOf") {
        let projected = intersect_any_of(branches.clone(), &[])?;
        if branches == projected || projected.as_array().is_some_and(|items| items.len() == 1) {
            obj.insert("oneOf".into(), projected);
        } else {
            if obj.contains_key("anyOf") {
                return Err(InvalidSchema::Unsupported);
            }
            obj.insert("anyOf".into(), projected);
        }
    }
    Ok(())
}
