use remoteai_dubias::{Decision, Detector, Output, generate_challenges, parse_numbers};
use std::collections::HashSet;

#[test]
fn creates_three_distinct_local_challenges() {
    let challenges = generate_challenges(3).unwrap();
    let lengths: HashSet<_> = challenges.iter().map(|c| c.expected_count).collect();
    assert_eq!(lengths.len(), 3);
    for c in challenges {
        assert!((292..=332).contains(&c.expected_count));
        assert!(c.prompt.contains(&c.expected_count.to_string()));
        assert!(!c.prompt.contains("{count}"));
    }
    assert!(generate_challenges(0).is_err());
    assert!(generate_challenges(4).is_err());
    assert_eq!(parse_numbers("1 then 33, 34, 355, 356"), [33, 34, 355]);
}

#[test]
fn matches_the_pinned_dubias_conformance_round_and_rejects_bad_samples() {
    // sdk/conformance/analyze.json, scored-claude-haiku-4.5
    let outputs: Vec<Output> = serde_json::from_str(include_str!("haiku.json")).unwrap();
    let detector = Detector::load().unwrap();
    assert_eq!(detector.built_at(), "2026-12-18T17:45:14.810Z");
    let result = detector.analyze(&outputs, true).unwrap();
    assert_eq!(result.decision, Decision::Scored);
    assert_eq!(result.results.len(), 84);
    assert_eq!(result.prediction, "claude-haiku-4.5");
    assert!((result.results[0].score - 6.473371632124447).abs() < 1e-9);
    assert!((result.probability.unwrap() - 0.9999999992703708).abs() < 1e-9);
    let partial = detector.analyze(&outputs[..2], true).unwrap();
    assert_eq!(partial.decision, Decision::Unscorable);
    assert!(partial.results.is_empty());
    let sorted = Output {
        text: (1..=300)
            .map(|n| n.to_string())
            .collect::<Vec<_>>()
            .join(","),
        expected_count: 300,
    };
    let result = detector.analyze(&vec![sorted; 3], true).unwrap();
    assert_eq!(result.decision, Decision::NotModel);
    assert!(result.results.is_empty());
}
