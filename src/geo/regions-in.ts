/** ISO 3166-2:IN subdivision code → the state name JioSaavn uses. Accepts TG and TS for Telangana. */
export const REGIONS_IN: Record<string, string> = {
  AN: "Andaman and Nicobar Islands",
  AP: "Andhra Pradesh",
  AR: "Arunachal Pradesh",
  AS: "Assam",
  BR: "Bihar",
  CH: "Chandigarh",
  CT: "Chhattisgarh",
  CG: "Chhattisgarh",
  DH: "Dadra and Nagar Haveli and Daman and Diu",
  DN: "Dadra and Nagar Haveli and Daman and Diu",
  DD: "Dadra and Nagar Haveli and Daman and Diu",
  DL: "Delhi",
  GA: "Goa",
  GJ: "Gujarat",
  HR: "Haryana",
  HP: "Himachal Pradesh",
  JK: "Jammu and Kashmir",
  JH: "Jharkhand",
  KA: "Karnataka",
  KL: "Kerala",
  LA: "Ladakh",
  LD: "Lakshadweep",
  MP: "Madhya Pradesh",
  MH: "Maharashtra",
  MN: "Manipur",
  ML: "Meghalaya",
  MZ: "Mizoram",
  NL: "Nagaland",
  OR: "Odisha",
  OD: "Odisha",
  PY: "Puducherry",
  PB: "Punjab",
  RJ: "Rajasthan",
  SK: "Sikkim",
  TN: "Tamil Nadu",
  TG: "Telangana",
  TS: "Telangana",
  TR: "Tripura",
  UP: "Uttar Pradesh",
  UT: "Uttarakhand",
  UK: "Uttarakhand",
  WB: "West Bengal",
};

export const stateName = (code: string | undefined): string | undefined => (code ? REGIONS_IN[code.toUpperCase()] : undefined);

const CITY_STATE: Record<string, string> = {
  mumbai: "MH",
  pune: "MH",
  nagpur: "MH",
  hyderabad: "TG",
  chennai: "TN",
  coimbatore: "TN",
  madurai: "TN",
  bengaluru: "KA",
  bangalore: "KA",
  mysuru: "KA",
  kolkata: "WB",
  delhi: "DL",
  "new delhi": "DL",
  ahmedabad: "GJ",
  surat: "GJ",
  jaipur: "RJ",
  lucknow: "UP",
  kochi: "KL",
  thiruvananthapuram: "KL",
  visakhapatnam: "AP",
  patna: "BR",
  bhopal: "MP",
  indore: "MP",
  chandigarh: "CH",
  goa: "GA",
  panaji: "GA",
};
/** Best-effort state for a bare ?city= override. */
export const stateCodeForCity = (city: string): string | undefined => CITY_STATE[city.trim().toLowerCase()];

const CITY_PIN: Record<string, string> = {
  mumbai: "400001",
  hyderabad: "500001",
  chennai: "600001",
  bengaluru: "560001",
  bangalore: "560001",
  delhi: "110001",
  "new delhi": "110001",
  kolkata: "700001",
  pune: "411001",
  ahmedabad: "380001",
  coimbatore: "641001",
  kochi: "682001",
  jaipur: "302001",
  lucknow: "226001",
};
/** JioSaavn ignores the PIN's value but drops the city section when it is empty, so always send one. */
export const pinFor = (city: string, given?: string): string =>
  given?.trim() ? given.trim() : (CITY_PIN[city.trim().toLowerCase()] ?? "000000");

/**
 * The city JioSaavn publishes a "What's Hot In …" section for, per state. Used when the user's own
 * city (often a suburb, e.g. Tambaram) has none. Only cities verified to return their own section.
 */
const STATE_HUB: Record<string, string> = {
  TN: "Chennai",
  MH: "Mumbai",
  TG: "Hyderabad",
  WB: "Kolkata",
  KL: "Kochi",
  GJ: "Ahmedabad",
};
export const stateHub = (stateCode: string | undefined): string | undefined => (stateCode ? STATE_HUB[stateCode.toUpperCase()] : undefined);
