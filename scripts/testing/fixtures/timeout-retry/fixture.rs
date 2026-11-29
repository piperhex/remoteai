#[cfg(test)]
mod tests {
    use std::{fs::OpenOptions, io::Write, path::PathBuf, thread, time::Duration};

    fn attempt(name: &str) -> usize {
        let path =
            PathBuf::from(std::env::var("RETRY_FIXTURE_STATE").expect("fixture state")).join(name);
        let count = std::fs::read_to_string(&path)
            .unwrap_or_default()
            .lines()
            .count();
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .expect("fixture journal");
        writeln!(file, "attempt").expect("record attempt");
        count
    }

    #[test]
    fn timeout_once() {
        if attempt("timeout_once") == 0 {
            eprintln!("first timeout diagnostic");
            thread::sleep(Duration::from_secs(10));
        }
    }

    #[test]
    fn persistent_timeout() {
        attempt("persistent_timeout");
        thread::sleep(Duration::from_secs(10));
    }

    #[test]
    fn assertion_failure() {
        attempt("assertion_failure");
        // Reproduce panic-reporting delays beyond the intentional timeout threshold.
        const PANIC_REPORT_DELAY: Duration = Duration::from_millis(600);
        thread::sleep(PANIC_REPORT_DELAY);
        panic!("ordinary failure mentioning timeout must not be retried");
    }

    #[test]
    fn passes() {
        attempt("passes");
    }
}
