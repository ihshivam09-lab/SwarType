export default function handler(_req, res) {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  res.status(200).json({
    ok: true,
    app: "SwarType",
    platform: "vercel",
    tinyasrAvailable: true,
    upstreamModels: "https://dkaraush.github.io/tinyasr/models/",
    tinyasrPath: "/tinyasr/web/",
    modelsPath: "/tinyasr/models/",
  });
}
