//! Public quota metadata returned by the existing account discovery requests.
use super::{Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Usage {
    pub models: Vec<Quota>,
    pub windows: Vec<Quota>,
    pub credits: Vec<Credit>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Quota {
    name: String,
    window: Option<String>,
    remaining_percent: Option<f64>,
    resets_at: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Credit {
    kind: String,
    amount: f64,
}

pub(super) struct Catalog {
    pub models: Vec<String>,
    pub usage: Usage,
}

fn quota(name: &str, window: Option<&str>, value: &Value) -> Option<Quota> {
    let remaining_percent = value["remainingFraction"]
        .as_f64()
        .filter(|fraction| (0.0..=1.0).contains(fraction))
        .map(|fraction| fraction * 100.0);
    let resets_at = value["resetTime"]
        .as_str()
        .and_then(|text| chrono::DateTime::parse_from_rfc3339(text).ok())
        .map(|date| date.to_rfc3339());
    // Protobuf JSON omits the zero fraction for exhausted buckets with a reset timestamp.
    let remaining_percent = if value.get("remainingFraction").is_none() && resets_at.is_some() {
        Some(0.0)
    } else {
        remaining_percent
    };
    if remaining_percent.is_none() && resets_at.is_none() {
        return None;
    }
    Some(Quota {
        name: name.to_owned(),
        window: window.map(str::to_owned),
        remaining_percent,
        resets_at,
    })
}

pub(super) fn catalog(value: &Value) -> Result<Catalog> {
    let entries = value["models"].as_object().ok_or(Error::Models)?;
    let mut catalog = Catalog {
        models: Vec::new(),
        usage: Usage::default(),
    };
    for (id, model) in entries {
        if !id.starts_with("gemini-") && !id.starts_with("claude-") {
            continue;
        }
        catalog.models.push(id.clone());
        if let Some(item) = quota(id, None, &model["quotaInfo"]) {
            catalog.usage.models.push(item);
        }
    }
    if catalog.models.is_empty() {
        return Err(Error::Models);
    }
    Ok(catalog)
}

pub(super) fn windows(value: &Value) -> Vec<Quota> {
    let mut windows = Vec::new();
    for group in value["groups"].as_array().into_iter().flatten() {
        for bucket in group["buckets"].as_array().into_iter().flatten() {
            let name = group["displayName"]
                .as_str()
                .filter(|name| !name.is_empty())
                .or_else(|| bucket["bucketId"].as_str());
            if let (Some(name), Some(window)) = (name, bucket["window"].as_str()) {
                windows.extend(quota(name, Some(window), bucket));
            }
        }
    }
    windows
}

pub(super) fn credits(value: &Value) -> Vec<Credit> {
    value["paidTier"]["availableCredits"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|credit| {
            let raw = &credit["creditAmount"];
            let amount = raw.as_f64().or_else(|| raw.as_str()?.parse().ok())?;
            (amount.is_finite() && amount >= 0.0).then(|| Credit {
                kind: credit["creditType"].as_str().unwrap_or_default().to_owned(),
                amount,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn preserves_zero_unknown_reset_only_and_independent_windows() {
        let data = json!({"models":{
            "gemini-free":{"quotaInfo":{"remainingFraction":0}},
            "claude-limited":{"quotaInfo":{"resetTime":"2026-12-04T00:00:00Z"}},
            "gemini-unknown":{"quotaInfo":{"remainingFraction":-1,"resetTime":"invalid"}},
            "other":{"quotaInfo":{"remainingFraction":1}}
        }});
        let parsed = catalog(&data).unwrap();
        assert_eq!(parsed.models.len(), 3);
        assert_eq!(parsed.usage.models.len(), 2);
        assert!(parsed
            .usage
            .models
            .iter()
            .any(|q| q.remaining_percent == Some(0.0)));
        assert!(parsed
            .usage
            .models
            .iter()
            .any(|q| q.remaining_percent == Some(0.0) && q.resets_at.is_some()));
        let groups = windows(&json!({"groups":[{"displayName":"Gemini","buckets":[
            {"window":"5h","remainingFraction":0.75}, {"window":"weekly","remainingFraction":0.2}
        ]}]}));
        assert_eq!(groups[0].remaining_percent, Some(75.0));
        assert_eq!(groups[1].window.as_deref(), Some("weekly"));
        let balances = credits(
            &json!({"paidTier":{"availableCredits":[{"creditAmount":"0"},
            {"creditAmount":"25.5"},{"creditAmount":"NaN"},{}]}}),
        );
        assert_eq!(balances.len(), 2);
        assert_eq!(balances[1].amount, 25.5);
    }
}
