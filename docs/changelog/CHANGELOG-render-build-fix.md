# Render build fix

Build failed at `apk add postgresql16-client` ("unable to select packages ... no such package").
Cause: `node:22-alpine` is a moving tag and now points at an Alpine release without PostgreSQL 16 packages.
Fix: pin the Alpine release (`node:22-alpine3.21`, and `node:20-alpine3.21` in backend/Dockerfile), which still ships
`postgresql16-client`. Matches the Postgres 16 database in render.yaml. Files: Dockerfile.render, backend/Dockerfile.
