// SPDX-License-Identifier: AGPL-3.0-only
// Exact subset of the previously released Whisper tiny.en ONNX Q8 pins.
export const WHISPER_REVISION = '794207fec2761281fe63a23a94b7e9f53a4efbc1';
export const WHISPER_MODEL_ID = 'Whisper-tiny.en-ONNX-q8@' + WHISPER_REVISION;
export const WHISPER_NEEDS = Object.freeze({steadyBytes: 192 * 1024 ** 2, peakBytes: 192 * 1024 ** 2, group: 'speech-in'});
export const whisperFiles = Object.freeze([
  Object.freeze({path: "config.json", bytes: 2197,
    sha256: "251ea843b5901a99efa58c0b99b8052c6019aa3e7d2baf46693a1128ff606233"}),
  Object.freeze({path: "generation_config.json", bytes: 1646,
    sha256: "7b2e8451ed5f118e75fdd991409d72119d21d2fef1eba9723f68fb9c57fe5dc9"}),
  Object.freeze({path: "vocab.json", bytes: 999186,
    sha256: "f6bd25a65e4e63ca31360e9fb11c7e4f9a391a78385d640acd814092dd6eee4f"}),
  Object.freeze({path: "onnx/encoder_model_quantized.onnx", bytes: 10124993,
    sha256: "e93ec822f16a8fd264e7de972ad17d615ea7334b75a52d54c50c2e18dd503a25"}),
  Object.freeze({path: "onnx/decoder_model_merged_quantized.onnx", bytes: 30718858,
    sha256: "c0592d0749413c960569e1c7fb806b060d5d18f3ebad4a95cbf9a77dc6e9be52"}),
]);
