# Monitoring belongs to the server lifecycle

Monitoring runs once per server instance, independently of browser connections. Clients receive a current snapshot and subsequent bounded updates over SSE; disconnecting or reconnecting a client must not start, stop, or duplicate probes. This separates the observed service state from the number of people viewing the launcher.
