// The ONLY list of JioSaavn `__call` values this API may make. No generic proxy.
export const CALLS = {
  launch: "webapi.getLaunchData",
  topSearches: "content.getTopSearches",
  trending: "content.getTrending",
  autocomplete: "autocomplete.get",
  searchSongs: "search.getResults",
  searchAlbums: "search.getAlbumResults",
  searchArtists: "search.getArtistResults",
  searchPlaylists: "search.getPlaylistResults",
  songDetails: "song.getDetails",
  albumDetails: "content.getAlbumDetails",
  playlistDetails: "playlist.getDetails",
  artistPage: "artist.getArtistPageDetails",
  artistMoreSongs: "artist.getArtistMoreSong",
  artistMoreAlbums: "artist.getArtistMoreAlbum",
  webapiGet: "webapi.get",
  radioCreateEntity: "webradio.createEntityStation",
  radioCreate: "webradio.createStation",
  radioCreateArtist: "webradio.createArtistStation",
  radioCreateFeatured: "webradio.createFeaturedStation",
  radioSongs: "webradio.getSong",
  radioDirectory: "webradio.getFeaturedStations",
  reco: "reco.getreco",
  recoAlbum: "reco.getAlbumReco",
  recoPlaylist: "reco.getPlaylistReco",
  topAlbumsOfYear: "search.topAlbumsoftheYear",
  artistOtherTopSongs: "search.artistOtherTopSongs",
} as const;

export type CallKey = keyof typeof CALLS;
export const ALLOWED_CALLS: ReadonlySet<string> = new Set(Object.values(CALLS));

/** Module `source` values that /v1/sections/:source may relay (extend only from recorded fixtures). */
export const SECTION_SOURCES: ReadonlySet<string> = new Set([
  CALLS.artistMoreSongs,
  CALLS.artistMoreAlbums,
  CALLS.albumDetails,
  CALLS.playlistDetails,
  CALLS.trending,
]);
