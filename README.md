# Spotify Playlist Filter

Build a new Spotify playlist from an existing one, keeping only the artists you pick.

## How it works

1. **Scan** -- The script connects to Spotify's API and pulls every track from a playlist. It then lists every artist that appears, sorted by how many tracks each has.

2. **Choose** -- That artist list gets written to a text file. You open it, delete the artists you don't want, and save. That's your filter.

3. **Build** -- Run the script again and it creates a brand new playlist in your Spotify account. A track only makes the cut if every artist on it is in your include list. Features with unwanted artists get skipped.

## Tech

- **Node.js** with ES modules
- **Spotify Web API** for reading playlists and creating new ones
- **OAuth 2.0** authorization code flow (opens browser once, then stores a refresh token)

## Quick start

```
npm install
npm run list-artists       # writes artists-in-playlist.txt
# edit artists-to-include.txt to keep who you want
npm start                  # creates the filtered playlist
```

Config goes in a `.env` file. See `.env.example` for the required variables.
