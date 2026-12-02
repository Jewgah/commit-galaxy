# Commit Galaxy

Every commit since 2019 as a galaxy that forms in front of you. One planet per repository, one shooting star per commit, played day by day from the first commit to today.

Live: https://jewgah.github.io/commit-galaxy/

## Privacy

Most of the work is in private repositories. `scripts/fetch-data.mjs` reads the signed-in account through `gh`, and private repositories are anonymized **before** the data is written: no name, no URL, no commit message. Only commits per day and the repository's language color survive. The script refuses to write if a private entry still carries an identity.

## Stack

- three.js r187 `WebGPURenderer` (falls back to WebGL2 on its own) and TSL node materials
- GPU-side background stars from `instanceIndex` hashes, fresnel planets without lights, bloom through `RenderPipeline`
- CPU-simulated shooting star pool streamed to the GPU as instanced attributes
- Vite, deployed to GitHub Pages by `.github/workflows/deploy.yml`

## Run

```bash
npm install
npm run data   # refresh src/galaxy.json (needs `gh auth login`)
npm run dev
```

Space plays and pauses, the slider scrubs the timeline, hovering a planet shows its commit count, clicking a public one opens it on GitHub. With reduced motion on, the finished galaxy is shown, paused.
