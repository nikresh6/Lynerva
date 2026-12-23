# Huddlemark cloud run

Code for the scheduled run in `.github/workflows/huddlemark-cloud.yml`. It downloads public nflverse files, saves
forecasts before kickoff, grades them after the games, and updates the project's own databases. This branch is generated
by `scripts/cloud-branch.mjs`. It holds no results, no prices and no credentials, and it never places an order.
