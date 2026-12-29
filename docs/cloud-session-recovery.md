# Cloud session recovery

If a connection drops while the app renews its cloud session, reconnect and allow the client to retry.
Sign in again if the session has expired, has been revoked or is no longer stored on the device.

A successful `/auth/refresh` rotates the refresh token. For 120 seconds, a retry with the previous
token can recover the same replacement without extending the window. PostgreSQL checks the user,
expiry and session state. Redis stores the encrypted replacement for that window.

Signing out or resetting the password prevents recovery. Signing out leaves local accounts and
synchronized server records intact. See [account storage and synchronization](architecture.md).
