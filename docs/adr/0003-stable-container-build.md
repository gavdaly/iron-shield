# Stable Rust and a separate frontend build

Iron Shield targets stable Rust and runs as a container. Frontend assets are built separately from the Rust application so the server build does not depend on nightly-only frontend tooling. Pin the toolchain and frontend dependencies for reproducible builds, and verify the resulting image with a smoke test.

The frontend uses a separately locked esbuild step; local automation, CI and the container build run it before serving assets.
