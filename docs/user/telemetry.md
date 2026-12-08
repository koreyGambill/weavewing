# Product usage data

Weavewing sends no product usage events. Upstream T3 Code sends them to `ingest.t3.codes`, which
forwards them to PostHog; Weavewing's server discards every event instead, so nothing is sent and no
installation identifier is saved. `WEAVE_TELEMETRY_ENABLED` and `WEAVE_POSTHOG_*` cannot turn
them on. The web, desktop, and mobile apps load no analytics SDK.

Weavewing's background provider checks run with each vendor's documented telemetry, error-reporting and
auto-update switches turned off, unless provider settings or managed policy set them. Your own turns use
the CLI's normal settings.

## Export diagnostics to your own receiver

To send traces, metrics, or logs to an OpenTelemetry receiver, open
**Settings > Maintenance > Diagnostics**, select an environment, and enter each signal's OTLP HTTP
endpoint under **OpenTelemetry export** (for example `http://localhost:4318/v1/traces`). Save, then
restart that environment's server. The receiver must be reachable from the server's machine.
**Test** sends an empty export from the server to check an endpoint before or after you save it;
saved endpoints are checked when the section opens. Checks send authentication headers only to
the signal's currently running endpoint and do not follow redirects. To check a new endpoint
that requires authentication, save it and restart the server first.

`WEAVE_OTLP_*_URL` and standard `OTEL_EXPORTER_OTLP_*` environment variables override the saved
settings. An overridden signal shows **Set by environment** and names the variable that set it, and its
**Test** checks the running endpoint instead of the field. Set `WEAVE_OTLP_HEADERS` for receivers configured with `WEAVE_OTLP_*_URL` that need authentication. Settings endpoints do not receive those headers. Use `WEAVE_OTLP_PROTOCOL=http/protobuf` for receivers that require protobuf. An endpoint set with `OTEL_EXPORTER_OTLP_*` takes its headers and protocol from
`OTEL_EXPORTER_OTLP_HEADERS` and `OTEL_EXPORTER_OTLP_PROTOCOL` instead.
