# website — Kinetics "coming soon" page

A single static page (HTML + CSS, no JavaScript, no web fonts, no analytics) announcing Kinetics.
It is an interim page requested by the owner; the full public website goes through the design process
in ROADMAP.md before it is built.

- Preview locally: `docker compose --profile website up website`, then open http://localhost:8080.
- Deploy: any static host. For Azure Static Web Apps, point the workflow at this folder with no build step:
  `app_location: "website"`, `output_location: ""`, `skip_app_build: true`.
  `staticwebapp.config.json` sets security headers (Azure Static Web Apps only).
- The screenshot in `assets/` is from the walking skeleton with **synthetic** athletes and is labelled as such.
