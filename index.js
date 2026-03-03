import "dotenv/config";
import axios from "axios";
import { createServer } from "http";
import open from "open";

const SPOTIFY_AUTH = "https://accounts.spotify.com";
const SPOTIFY_API = "https://api.spotify.com/v1";
const REDIRECT_URI = "http://127.0.0.1:8888/callback";
const SCOPES = [
  "playlist-read-private",
  "playlist-read-collaborative",
  "playlist-modify-public",
  "playlist-modify-private",
].join(" ");
const TOKEN_FILE = ".tokens.json";
const ARTISTS_LIST_FILE = "artists-in-playlist.txt";
const ARTISTS_TO_INCLUDE_FILE = "artists-to-include.txt";
const TRACKS_PAGE_SIZE = 50;
const ADD_TRACKS_BATCH = 100;

function getEnv(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name} in .env`);
  return v;
}

function authUrl(clientId) {
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: REDIRECT_URI,
    scope: SCOPES,
  });
  return `${SPOTIFY_AUTH}/authorize?${params}`;
}

async function exchangeCode(clientId, clientSecret, code) {
  const { data } = await axios.post(
    `${SPOTIFY_AUTH}/api/token`,
    new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
    }),
    {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      auth: { username: clientId, password: clientSecret },
    }
  );
  return data;
}

async function refreshAccessToken(clientId, clientSecret, refreshToken) {
  const { data } = await axios.post(
    `${SPOTIFY_AUTH}/api/token`,
    new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
    {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      auth: { username: clientId, password: clientSecret },
    }
  );
  return data;
}

function startAuthServer(clientId, clientSecret) {
  return new Promise((resolve, reject) => {
    const server = createServer(async (req, res) => {
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (url.pathname !== "/callback") {
        res.writeHead(404).end();
        return;
      }
      const code = url.searchParams.get("code");
      if (!code) {
        res.writeHead(400);
        res.end("Missing code. Try again.");
        server.close();
        reject(new Error("No code in callback"));
        return;
      }
      try {
        const tokens = await exchangeCode(clientId, clientSecret, code);
        const fs = await import("fs");
        fs.writeFileSync(
          TOKEN_FILE,
          JSON.stringify(
            {
              access_token: tokens.access_token,
              refresh_token: tokens.refresh_token,
              expires_at: Date.now() + tokens.expires_in * 1000,
            },
            null,
            2
          )
        );
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(
          "<p>Done! You can close this tab and return to the terminal.</p>"
        );
        server.close();
        resolve(tokens.access_token);
      } catch (e) {
        res.writeHead(500);
        res.end("Token exchange failed: " + e.message);
        server.close();
        reject(e);
      }
    });
    server.listen(8888, () => {
      open(authUrl(clientId));
      console.log("Opened browser. Log in with Spotify and approve access.");
    });
  });
}

async function getAccessToken(clientId, clientSecret) {
  const fs = await import("fs");
  if (fs.existsSync(TOKEN_FILE)) {
    const saved = JSON.parse(fs.readFileSync(TOKEN_FILE, "utf8"));
    if (saved.expires_at > Date.now() + 60_000) {
      return saved.access_token;
    }
    if (saved.refresh_token) {
      const data = await refreshAccessToken(
        clientId,
        clientSecret,
        saved.refresh_token
      );
      const next = {
        access_token: data.access_token,
        refresh_token: saved.refresh_token,
        expires_at: Date.now() + data.expires_in * 1000,
      };
      if (data.refresh_token) next.refresh_token = data.refresh_token;
      fs.writeFileSync(TOKEN_FILE, JSON.stringify(next, null, 2));
      return next.access_token;
    }
  }
  return startAuthServer(clientId, clientSecret);
}

function api(accessToken) {
  return axios.create({
    baseURL: SPOTIFY_API,
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

async function getAllPlaylistTracks(client, playlistId) {
  const { data: playlist } = await client.get(`/playlists/${playlistId}`);
  console.log(`Playlist: "${playlist.name}" by ${playlist.owner?.display_name}`);

  const paging = playlist.items;
  const tracks = [];

  for (const entry of paging.items || []) {
    const t = entry.track || entry.item || entry;
    if (t?.id) tracks.push(t);
  }

  let nextUrl = paging.next || null;
  while (nextUrl) {
    const { data } = await axios.get(nextUrl, {
      headers: client.defaults.headers,
    });
    for (const entry of data.items || []) {
      const t = entry.track || entry.item || entry;
      if (t?.id) tracks.push(t);
    }
    nextUrl = data.next;
  }

  return tracks;
}

function filterTracksByArtists(tracks, artistNames) {
  const names = new Set(
    artistNames.map((a) => a.trim().toLowerCase())
  );
  return tracks.filter((t) => {
    const artists = t.artists || [];
    const hasIncluded = artists.some((a) => names.has((a.name || "").trim().toLowerCase()));
    const hasExcluded = artists.some((a) => !names.has((a.name || "").trim().toLowerCase()));
    return hasIncluded && !hasExcluded;
  });
}

async function getCurrentUserId(client) {
  const { data } = await client.get("/me");
  return data.id;
}

async function createPlaylist(client, userId, name, description) {
  try {
    const { data } = await client.post(`/me/playlists`, {
      name,
      description: description || "",
      public: true,
    });
    return data.id;
  } catch (e) {
    console.error("Create playlist failed:", e.response?.status, JSON.stringify(e.response?.data));
    throw e;
  }
}

async function addTracksToPlaylist(client, playlistId, trackUris) {
  for (let i = 0; i < trackUris.length; i += ADD_TRACKS_BATCH) {
    const batch = trackUris.slice(i, i + ADD_TRACKS_BATCH);
    await client.post(`/playlists/${playlistId}/items`, { uris: batch });
  }
}

function getArtistsFromTracks(tracks) {
  const countByArtist = new Map();
  for (const t of tracks) {
    for (const a of t.artists || []) {
      const name = (a.name || "").trim();
      if (!name) continue;
      countByArtist.set(name, (countByArtist.get(name) || 0) + 1);
    }
  }
  return [...countByArtist.entries()].sort((a, b) => b[1] - a[1]);
}

async function readArtistsToInclude() {
  const fs = await import("fs");
  if (!fs.existsSync(ARTISTS_TO_INCLUDE_FILE)) return null;
  const text = fs.readFileSync(ARTISTS_TO_INCLUDE_FILE, "utf8");
  return text
    .split("\n")
    .map((line) => line.replace(/\s*\(\d+\)\s*$/, "").trim())
    .filter(Boolean);
}

function parseArgs() {
  const listArtists = process.argv.includes("--list-artists");
  const source =
    process.env.SOURCE_PLAYLIST_ID ||
    process.argv.find((a) => a.startsWith("--playlist="))?.slice(11);
  const artistsEnv = process.env.ARTISTS;
  const artistsArg = process.argv.find((a) => a.startsWith("--artists="))?.slice(10);
  let artists = artistsArg
    ? artistsArg.split(",").map((a) => a.trim())
    : artistsEnv
      ? artistsEnv.split(",").map((a) => a.trim())
      : null;
  const name =
    process.env.NEW_PLAYLIST_NAME ||
    process.argv.find((a) => a.startsWith("--name="))?.slice(7) ||
    "Filtered by artists";
  return { listArtists, source, artists, name };
}

async function main() {
  const clientId = getEnv("SPOTIFY_CLIENT_ID");
  const clientSecret = getEnv("SPOTIFY_CLIENT_SECRET");
  const { listArtists, source, artists: artistsArg, name } = parseArgs();

  if (!source) {
    console.error(
      "Usage: set SOURCE_PLAYLIST_ID in .env or run with --playlist=PLAYLIST_ID"
    );
    console.error(
      "Playlist ID is the part after /playlist/ in the Spotify URL."
    );
    process.exit(1);
  }

  const accessToken = await getAccessToken(clientId, clientSecret);
  const client = api(accessToken);

  console.log("Fetching source playlist...");
  const allTracks = await getAllPlaylistTracks(client, source);
  console.log(`Found ${allTracks.length} tracks.`);

  if (listArtists) {
    const artistCounts = getArtistsFromTracks(allTracks);
    const fs = await import("fs");
    const lines = artistCounts.map(([artist, count]) => `${artist} (${count})`);
    fs.writeFileSync(ARTISTS_LIST_FILE, lines.join("\n"), "utf8");
    console.log(`Wrote ${artistCounts.length} artists to ${ARTISTS_LIST_FILE}`);
    console.log("");
    console.log("Next: copy it to " + ARTISTS_TO_INCLUDE_FILE + ", delete the artists you don't want (one per line), then run:");
    console.log("  npm start");
    return;
  }

  let artists = artistsArg;
  if (!artists?.length) {
    artists = await readArtistsToInclude();
  }
  if (!artists?.length) {
    console.error("No artists to include. Either:");
    console.error("  1. Run with --list-artists, then edit " + ARTISTS_TO_INCLUDE_FILE + " and run again");
    console.error("  2. Set ARTISTS=... in .env or use --artists=\"A, B\"");
    process.exit(1);
  }

  const filtered = filterTracksByArtists(allTracks, artists);
  console.log(`Matched ${filtered.length} tracks by: ${artists.join(", ")}.`);

  if (filtered.length === 0) {
    console.log("No tracks to add. Done.");
    return;
  }

  const newPlaylistId = await createPlaylist(client, null, name, "");
  const uris = filtered.map((t) => t.uri);
  await addTracksToPlaylist(client, newPlaylistId, uris);
  console.log(`Created playlist "${name}" with ${filtered.length} tracks.`);
}

main().catch((e) => {
  console.error(e.response?.data || e.message);
  process.exit(1);
});
