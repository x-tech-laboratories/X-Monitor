# Theme

The dashboard is themed with **Halon**, the X-Tech theme: slate plus a single blue, a recessed navigation frame,
ghost-first controls and hairline structure, in a light and a dark scheme that share one token set. Every colour lives
in Halon's `halon-tokens.css`, the component rules that use those tokens in `halon.css`, and X-Monitor's own styles
(`src/web/app.css`, `src/web/widgets/widgets.css`) use only the tokens. The charts are drawn with the same tokens, so
they follow the scheme too.

The scheme follows the system's light or dark setting until you pick one with the theme button in the top bar. The
choice is kept in that browser.

The config's `theme` pins a look for every browser, through the X-App base app: `scheme` (`light`, `dark` or `system`)
takes the theme button away and shows that scheme, and `colors` sets Halon tokens in both schemes, such as
`{ "scheme": "dark", "colors": { "accent": "#7c3aed", "status-danger": "#e11d48" } }`. A change takes effect on restart.
An older config's keys (`primary`, `background`, `text`, `status_online` and the rest) are moved onto their tokens by
`x-monitor config migrate` and the NixOS module.
