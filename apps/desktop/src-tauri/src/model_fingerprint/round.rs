use super::{Failure, Registry, Result, SAMPLES};
use remoteai_dubias::{generate_challenges, parse_numbers, Decision, Detector, Output};
use serde::Serialize;
use uuid::Uuid;

const CANDIDATES: usize = 5;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Sample {
    pub(super) count: usize,
    expected_count: u64,
    failure: Option<Failure>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Analysis {
    reference_date: String,
    used_samples: usize,
    candidates: Vec<Candidate>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Candidate {
    model: String,
    name: String,
    family: String,
    score: f64,
    probability: Option<f64>,
}

/// The scorer sees only generated challenge replies. Network operations and credentials
/// stay in the host callback. Abort the round on failure instead of consuming more quota.
pub(super) fn run(
    state: &Registry,
    id: Uuid,
    mut send: impl FnMut(&str) -> Result<String>,
) -> Result<Analysis> {
    state.active(id)?;
    let detector = Detector::load().map_err(|_| Failure::Reference)?;
    let challenges = generate_challenges(SAMPLES).map_err(|_| Failure::Reference)?;
    let mut outputs = Vec::with_capacity(SAMPLES);
    for challenge in challenges {
        state.active(id)?;
        let reply = send(&challenge.prompt);
        let sample = sample(&reply, challenge.expected_count);
        let failure = sample.failure;
        state.record(id, sample)?;
        if let Some(reason) = failure {
            return Err(reason);
        }
        outputs.push(Output {
            text: reply?,
            expected_count: challenge.expected_count,
        });
    }
    score(&detector, &outputs)
}

fn sample(reply: &Result<String>, expected_count: u64) -> Sample {
    let count = reply.as_ref().map_or(0, |text| parse_numbers(text).len());
    let failure = match reply {
        Err(reason) => Some(*reason),
        Ok(_) if !remoteai_dubias::is_sufficient(count, expected_count) => {
            Some(Failure::Insufficient)
        }
        Ok(_) => None,
    };
    Sample {
        count,
        expected_count,
        failure,
    }
}

fn score(detector: &Detector, outputs: &[Output]) -> Result<Analysis> {
    let analysis = detector
        .analyze(outputs, true)
        .map_err(|_| Failure::Reference)?;
    match analysis.decision {
        Decision::Scored => {}
        Decision::NotModel => return Err(Failure::NotModel),
        _ => return Err(Failure::Insufficient),
    }
    let candidates = analysis
        .results
        .into_iter()
        .take(CANDIDATES)
        .map(|result| Candidate {
            model: result.model,
            name: result.display_name,
            family: result.family_name,
            score: result.score,
            probability: result.probability,
        })
        .collect();
    Ok(Analysis {
        reference_date: detector.built_at().into(),
        used_samples: analysis.used_outputs,
        candidates,
    })
}
