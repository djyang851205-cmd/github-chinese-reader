# GitHub Chinese Reader

A desktop client for Chinese-speaking users to browse GitHub with automatic translation, project details, trending lists, and one-click local deployment.

Version: 1.0
Author: wayne

## What it does

- Local project cards in Chinese for every search
- Translates project descriptions, README files, trending lists, and issue titles
- Works with a local large language model or any OpenAI-compatible API
- Personalized ranking based on your interests, searches, and clicks
- One-click deployment to `E:\Software\<repo>` with automatic Node.js / Python dependency detection
- Opens real GitHub pages in your default browser while keeping the reader on the local page
- Follows Windows light and dark themes

## Quick start

```bash
npm install
npm start
```

Make sure your local model service is running before first launch.

## Screenshot

![Home](docs/screenshot.png)

## Privacy

- No certificates, signing keys, or local model connection details are included in this repository
- Code blocks, commands, and variable names are never translated
- Deployment logs and caches are written to `D:\`, not `C:\`

## License

MIT

