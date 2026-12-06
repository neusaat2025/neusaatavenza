# Phase 6 - iOS release configuration

Open `apps/mobile/ios/Runner.xcworkspace` in Xcode and:

1. Select the `Runner` target -> Signing & Capabilities.
2. Set the Team and a unique Bundle Identifier per environment, e.g.
   - Dev:     `com.neusaat.pharmarep.dev`
   - Staging: `com.neusaat.pharmarep.staging`
   - Prod:    `com.neusaat.pharmarep`
3. Add three schemes (Dev / Staging / Prod) duplicating the existing
   `Runner` scheme. Each scheme should pass `--dart-define=APP_ENV=<env>`
   via "Run > Arguments Passed On Launch" in Xcode (Flutter forwards
   these to `String.fromEnvironment`).
4. Distribute via App Store Connect using an App Store provisioning
   profile. Upload symbols to Sentry as part of the CI archive step.

The CI workflow `.github/workflows/mobile-build.yml` automates the
`flutter build ipa` step; signing happens via Apple's App Store Connect
API key stored as a GitHub secret (`APP_STORE_CONNECT_KEY`).
