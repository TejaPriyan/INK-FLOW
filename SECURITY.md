# Security & Privacy Policy

## Privacy-First Design

InkFlow is a **100% client-side static web application**:

- **Zero uploads:** Every photo, pasted image, or webcam capture is decoded and processed strictly inside your browser's memory.
- **Zero tracking:** No analytics scripts, telemetry, cookies, or third-party CDNs are loaded.
- **Zero backend:** No API keys, user accounts, or external servers exist.
- **Safe exports:** SVG titles, colours, and CSV/PDF fields are strictly sanitized against XML/CSS/CSV/PDF injection before file generation.

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.5.x` (latest on `main`) | Yes |
| `< 0.5.0` | Please upgrade to the latest release |

## Reporting a Vulnerability

If you discover a security vulnerability (for example, XSS in SVG/HTML output, service worker cache poisoning, or unsafe file-handling behaviour):

1. **Do not** open a public issue with exploit details.
2. Report it privately using [GitHub Private Vulnerability Reporting](https://github.com/TejaPriyan/INK-FLOW/security/advisories/new) on this repository.
3. Include a clear description, reproduction steps, and affected browser/OS.

We aim to acknowledge reports within 48 hours and publish a fix promptly.
