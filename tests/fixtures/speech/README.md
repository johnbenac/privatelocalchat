# Speech fixture

`whisper-spoken-fixture.f32` is the published positive audio fixture of model-runtime 1.14.1 (`testkit/whisper-spoken-fixture.f32`): a synthetic
sentence made with Festival Lite through FFmpeg's `flite` filter, 16 kHz mono little-endian float32, 39,120 samples (2.445 s), SHA-256
`224d749055d08f2181d23dfe4647f8becc2524c7e8e2fcef43fe33c9247de4f5`. The real Whisper model hears it as "The local model can hear this sentence."
`tests/e2e/live-capture.e2e.mjs` wraps it in a WAV file and gives it to Chromium as the fake microphone.
