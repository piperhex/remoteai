# All-account average quota display

The **All-account average** switch in Usage settings defaults to off and applies to both the floating bubble and the pet data card. Disabling it restores the existing current-account, provider, or concurrent
routing display. It does not select accounts or change routing, API credentials, or accounting.

The desktop backend reads cached usage snapshots for every imported account, including accounts
disabled for automatic routing. API Providers are not account quota windows and are excluded.
Each account has equal weight. Five-hour (300-minute) and weekly (10,080-minute) windows have separate
denominators, identified by duration even if primary and secondary are reversed. Zero is a real value;
missing, non-finite, and out-of-range percentages are unknown. A window without any valid values shows
`--`. For example, five-hour remaining values 82%, 75%, and 50% average to 69%; weekly remaining values
78%, 75%, and 72% average to 75%. Rounding happens only for display.

Cached values remain visible when stale or an account refresh fails. The bubble tooltip reports the
number of contributing accounts for each window and warns about stale data. Accounts have different reset schedules, so averages have no single reset
countdown or reset-credit count. The classic bubble displays an average marker instead. Clicking the
bubble refreshes all accounts through the existing usage-refresh command. While subscribed, the desktop
host samples the cached `quotaDisplay` every 2.5 seconds and pushes changes. Display updates do not
issue upstream usage queries. Account and Provider observations use the host's shared usage subscription.

Desktop local mode and a browser served by that desktop use the same async backend commands. Validate with the quota-display Rust tests, useQuotaDisplay tests and
`node --test scripts/quota-display.browser.test.mjs`.
