use super::UsagePolicy;
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(super) enum Target {
    Account(String),
    Provider(String),
}

impl Target {
    pub(super) fn included(&self, policy: &UsagePolicy) -> bool {
        match self {
            Self::Account(id) => policy.accounts.iter().any(|entry| &entry.id == id),
            Self::Provider(id) => policy.providers.iter().any(|entry| &entry.id == id),
        }
    }
}

#[derive(Default)]
pub(super) struct Schedule {
    last: HashMap<Target, Instant>,
}

impl Schedule {
    /// Use the shortest requested period. Re-rendering a view must never postpone other viewers' reads.
    pub(super) fn plan<'a>(
        &mut self,
        now: Instant,
        policies: impl Iterator<Item = &'a UsagePolicy>,
    ) -> (Vec<Target>, Option<Instant>) {
        let mut periods = HashMap::<Target, Duration>::new();
        for policy in policies {
            for (target, seconds) in policy
                .accounts
                .iter()
                .map(|item| (Target::Account(item.id.clone()), item.seconds))
                .chain(
                    policy
                        .providers
                        .iter()
                        .map(|item| (Target::Provider(item.id.clone()), item.seconds)),
                )
            {
                let period = Duration::from_secs(seconds);
                let entry = periods.entry(target).or_insert(period);
                *entry = (*entry).min(period);
            }
        }
        self.last.retain(|key, _| periods.contains_key(key));
        let mut due = Vec::new();
        let mut next = None;
        for (target, period) in periods {
            let last = self.last.entry(target.clone()).or_insert(now);
            if *last + period <= now {
                *last = now;
                due.push(target);
            }
            let deadline = *last + period;
            next = Some(next.map_or(deadline, |current: Instant| current.min(deadline)));
        }
        (due, next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::usage_subscription::Interest;

    fn interest(seconds: u64) -> Interest {
        Interest {
            id: "same-id".to_owned(),
            seconds,
        }
    }

    #[test]
    fn observers_merge_and_removed_targets_stop_without_a_catch_up_burst() {
        let now = Instant::now();
        let mut clock = Schedule::default();
        let all = UsagePolicy {
            accounts: vec![interest(60)],
            providers: vec![interest(20)],
        };
        let active = UsagePolicy {
            accounts: vec![interest(10)],
            providers: vec![],
        };
        let tick = |n| now + Duration::from_secs(n);
        assert_eq!(
            clock.plan(now, [&all, &active].into_iter()),
            (vec![], Some(tick(10)))
        );
        assert_eq!(
            clock.plan(tick(10), [&all, &active].into_iter()).0,
            vec![Target::Account("same-id".into())]
        );
        assert_eq!(
            clock.plan(tick(20), [&all].into_iter()).0,
            vec![Target::Provider("same-id".into())]
        );
        assert_eq!(
            clock.plan(tick(1800), [&all, &active].into_iter()).0.len(),
            2
        );
        assert_eq!(clock.plan(tick(1800), [&all].into_iter()).0.len(), 0);
        assert_eq!(clock.plan(tick(1800), std::iter::empty()), (vec![], None));
    }

    #[test]
    fn rejects_invalid_periods_and_unrecognized_operations() {
        for seconds in [0, 3601] {
            assert!(UsagePolicy {
                accounts: vec![interest(seconds)],
                providers: vec![]
            }
            .validate()
            .is_err());
        }
        assert!(serde_json::from_str::<UsagePolicy>(
            r#"{"accounts":[],"providers":[],"consume":true}"#
        )
        .is_err());
    }
}
