# Krikbuzz Live

Real-time cricket match centre. See ARCHITECTURE.md for the design.

## Run the server
```bash
cd server
cp .env.example .env      # fill DATABASE_URL and JWT_SECRET
npm install
npm run migrate
npm run dev
npm test                  # add DATABASE_URL=... to include database tests
```
