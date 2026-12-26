//! A live Agent Hub turn may need both a transparent reconnect and a new
//! continuation. They spend the same attempts, even across client connections.
use super::*;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Weak,
};

const DELAYS: [u64; 5] = [1, 3, 5, 7, 10];

#[derive(Clone, Default)]
pub(crate) struct RetryBudget(Arc<AtomicUsize>);

impl RetryBudget {
    pub(super) fn exhausted(&self) -> bool {
        self.0.load(Ordering::Acquire) >= DELAYS.len()
    }

    /// A failed safety check must not consume an attempt.
    pub(crate) fn reserve(&self) -> Option<(usize, Duration)> {
        let index = self
            .0
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |n| {
                (n < DELAYS.len()).then_some(n + 1)
            })
            .ok()?;
        Some((index + 1, Duration::from_secs(DELAYS[index])))
    }
}

/// Only the app-server reader owns the lifetime of a GUI turn. Never let an
/// external proxy request, a background operation or a stale turn borrow it.
#[derive(Default)]
pub(crate) struct LiveBudgets(Mutex<HashMap<String, (String, Weak<AtomicUsize>)>>);

impl LiveBudgets {
    pub(crate) fn bind(&self, thread: &str, turn: &str, budget: &RetryBudget) {
        if let Ok(mut live) = self.0.lock() {
            live.retain(|_, (_, counter)| counter.strong_count() > 0);
            live.insert(thread.into(), (turn.into(), Arc::downgrade(&budget.0)));
        }
    }

    pub(super) fn get(&self, thread: &str, turn: &str) -> Option<RetryBudget> {
        let live = self.0.lock().ok()?;
        let (current, counter) = live.get(thread)?;
        (current == turn).then(|| counter.upgrade().map(RetryBudget))?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reconnect_and_continuation_share_five_delays_for_the_exact_live_turn() {
        let registry = LiveBudgets::default();
        let budget = RetryBudget::default();
        registry.bind("chat", "first", &budget);
        assert!(registry.get("other", "first").is_none());
        assert!(registry.get("chat", "other").is_none());
        let first = registry.get("chat", "first").unwrap();
        assert_eq!(first.reserve(), Some((1, Duration::from_secs(1))));
        assert_eq!(budget.reserve(), Some((2, Duration::from_secs(3))));
        registry.bind("chat", "continued", &budget);
        assert!(registry.get("chat", "first").is_none());
        let next = registry.get("chat", "continued").unwrap();
        for (attempt, seconds) in [(3, 5), (4, 7), (5, 10)] {
            assert_eq!(
                next.reserve(),
                Some((attempt, Duration::from_secs(seconds)))
            );
        }
        assert!(budget.reserve().is_none());
        assert!(first.exhausted());
        drop((budget, first, next));
        assert!(registry.get("chat", "continued").is_none());
    }
}
