# Development and container builds

Install Node.js and the Rust toolchain specified in `rust-toolchain.toml`, then run `just run`. The `just frontend` recipe installs the locked npm dependencies and builds the assets in `frontend/dist`; `just build` and `just ci` run it automatically. When invoking Cargo directly, run `just frontend` first to serve the latest assets.

Build the image with `docker build -t iron-shield .`. Supply a JSON5 configuration file at runtime, for example:

```sh
docker run --rm -p 3000:3000 -v "$PWD/config.json5:/app/config.json5" iron-shield
```

The configuration mount must be writable if the dashboard settings editor is used. The application listens on port 3000 by default.
