# LUT-Preset
Useful for making LUTS from reference Image

## AI-assisted region matching

1. Open Stillmatch on GitHub Pages or serve this folder over HTTP locally, for example with `python -m http.server 8000`, then open `http://localhost:8000/`.
2. Load a shot or SDR frame and a reference photo. Choose **Paired regions** under **Match using**, then click **Suggest with AI**.
3. Review the numbered suggestions in both images. Use them to build the LUT, or dismiss them and pair regions manually. Use **Undo** to remove pairs from the end.
4. Adjust the match strength, preview the grade, and export the .cube file.

The matcher uses [DINOv2 Small ONNX](https://huggingface.co/onnx-community/dinov2-small-ONNX) through [Transformers.js](https://huggingface.co/docs/transformers.js/). The first use needs an internet connection to download the runtime and about 24 MB of model weights. Images are processed on your device. The model suggests visually similar patches, and Stillmatch calculates a global LUT from the pairs you accept. If it finds no suitable pairs, try manual pairing. For DJI D-Log M, normalize the source to SDR first and apply the exported LUT after the same normalization in Resolve.
