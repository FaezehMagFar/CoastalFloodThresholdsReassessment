/* Shared display settings for the dashboard: colors and the places offered in each state. */
(function () {
  "use strict";

  // Expected cost per block (magnitude): one warm ramp, low to high. On the dark
  // basemap the ramp runs dim to bright so the highest class still stands out.
  // Flood categories (ordered): one blue ramp, Below Minor to Major.
  window.REVA_COLORS = {
    ramp: {
      light: ["#fed976", "#feb24c", "#fd8d3c", "#f03b20", "#bd0026"],
      dark: ["#6b1d3a", "#a52c3f", "#d8483a", "#f58b3b", "#fed976"]
    },
    categories: {
      light: ["#84b9f3", "#338ced", "#1b64be", "#0e3d7e"],
      dark: ["#1757ac", "#338ced", "#84b9f3", "#cce3fd"]
    },
    rest: {light: "#c2c8ce", dark: "#56626e"},
    bar: {light: "#257de0", dark: "#338ced"},
    outsideRecord: "#7a5195"
  };

  // [name, latitude, longitude, pilot-city key]. A place is listed only when the
  // published block tiles cover it, so this list can be longer than what is shown.
  // A pilot-city key opens that city's full block-level cost map instead.
  window.REVA_PLACES = {
    "01": [["Mobile", 30.6954, -88.0399, "Mobile"], ["Gulf Shores", 30.246, -87.7008],
      ["Orange Beach", 30.2944, -87.5736], ["Dauphin Island", 30.2555, -88.1097],
      ["Bayou La Batre", 30.4035, -88.2478], ["Fairhope", 30.523, -87.9033]],
    "09": [["Bridgeport", 41.1792, -73.1894], ["New Haven", 41.3083, -72.9279],
      ["Stamford", 41.0534, -73.5387], ["Norwalk", 41.1177, -73.4082],
      ["New London", 41.3557, -72.0995], ["Old Saybrook", 41.2918, -72.3762]],
    "10": [["Wilmington", 39.7447, -75.5484], ["New Castle", 39.662, -75.5663],
      ["Dover", 39.1582, -75.5244], ["Lewes", 38.7746, -75.1393],
      ["Rehoboth Beach", 38.7209, -75.076], ["Bethany Beach", 38.5396, -75.0552]],
    "12": [["Key West", 24.5551, -81.78, "Key_West"], ["Miami", 25.7617, -80.1918],
      ["Miami Beach", 25.7907, -80.13], ["Fort Lauderdale", 26.1224, -80.1373],
      ["Naples", 26.142, -81.7948], ["Fort Myers", 26.6406, -81.8723],
      ["Tampa", 27.9506, -82.4572], ["St. Petersburg", 27.7676, -82.6403],
      ["Cedar Key", 29.1386, -83.0351], ["Panama City", 30.1588, -85.6602],
      ["Pensacola", 30.4213, -87.2169], ["Daytona Beach", 29.2108, -81.0228],
      ["St. Augustine", 29.9012, -81.3124], ["Jacksonville", 30.3322, -81.6557]],
    "13": [["Savannah", 32.0809, -81.0912], ["Tybee Island", 32.0002, -80.8457],
      ["Darien", 31.3702, -81.434], ["Brunswick", 31.15, -81.4915],
      ["St. Simons Island", 31.1505, -81.3695], ["St. Marys", 30.7305, -81.5465]],
    "22": [["New Orleans", 29.9511, -90.0715], ["Slidell", 30.2752, -89.7812],
      ["Houma", 29.5958, -90.7195], ["Grand Isle", 29.2366, -89.9873],
      ["Morgan City", 29.6994, -91.2068], ["Lake Charles", 30.2266, -93.2174],
      ["Cameron", 29.7977, -93.3252]],
    "23": [["Portland", 43.6591, -70.2568], ["Kennebunkport", 43.3615, -70.4767],
      ["Bath", 43.9106, -69.8206], ["Rockland", 44.1037, -69.1089],
      ["Belfast", 44.4259, -69.0064], ["Bar Harbor", 44.3876, -68.2039],
      ["Eastport", 44.9062, -66.99]],
    "24": [["Baltimore", 39.2904, -76.6122], ["Annapolis", 38.9784, -76.4922],
      ["Cambridge", 38.5632, -76.0788], ["Salisbury", 38.3607, -75.5994],
      ["Crisfield", 37.9835, -75.8538], ["Ocean City", 38.3365, -75.0849]],
    "28": [["Bay St. Louis", 30.3088, -89.33], ["Gulfport", 30.3674, -89.0928],
      ["Biloxi", 30.396, -88.8853], ["Ocean Springs", 30.4113, -88.8278],
      ["Pascagoula", 30.3658, -88.5561]],
    "33": [["Portsmouth", 43.0718, -70.7626], ["Rye", 43.0134, -70.7709],
      ["Hampton Beach", 42.9076, -70.812], ["Seabrook", 42.8948, -70.8712],
      ["Dover", 43.1979, -70.8737]],
    "34": [["Atlantic City", 39.3643, -74.4229, "Atlantic_City"], ["Jersey City", 40.7178, -74.0431],
      ["Hoboken", 40.744, -74.0324], ["Newark", 40.7357, -74.1724],
      ["Toms River", 39.9537, -74.1979], ["Beach Haven", 39.5593, -74.2432],
      ["Ocean City", 39.2776, -74.5746], ["Cape May", 38.9351, -74.906]],
    "36": [["Lower Manhattan", 40.7075, -74.0113], ["Coney Island", 40.5755, -73.9707],
      ["Staten Island", 40.5795, -74.1502], ["Rockaway", 40.586, -73.816],
      ["Long Beach", 40.5884, -73.6579], ["Freeport", 40.6576, -73.5832],
      ["Montauk", 41.0359, -71.9545]],
    "37": [["Wilmington", 34.2104, -77.8868], ["Morehead City", 34.7229, -76.726],
      ["Beaufort", 34.7182, -76.6638], ["New Bern", 35.1085, -77.0441],
      ["Hatteras", 35.2193, -75.6902], ["Nags Head", 35.9574, -75.6241],
      ["Elizabeth City", 36.2946, -76.2511]],
    "44": [["Providence", 41.824, -71.4128], ["Warwick", 41.7001, -71.4162],
      ["Bristol", 41.6771, -71.2662], ["Newport", 41.4901, -71.3128],
      ["Narragansett", 41.4501, -71.4495], ["Westerly", 41.3776, -71.8273]],
    "45": [["Charleston", 32.7765, -79.9311], ["Folly Beach", 32.6552, -79.9404],
      ["Beaufort", 32.4316, -80.6698], ["Hilton Head Island", 32.2163, -80.7526],
      ["Georgetown", 33.3768, -79.2945], ["Myrtle Beach", 33.6891, -78.8867]],
    "48": [["Galveston", 29.3013, -94.7977, "Galveston"], ["Baytown", 29.7355, -94.9774],
      ["Port Arthur", 29.885, -93.9399], ["Freeport", 28.9541, -95.3597],
      ["Port Lavaca", 28.615, -96.6261], ["Rockport", 28.0206, -97.0544],
      ["Corpus Christi", 27.8006, -97.3964], ["South Padre Island", 26.1118, -97.1681],
      ["Brownsville", 25.9017, -97.4975]],
    "51": [["Norfolk", 36.8508, -76.2859], ["Portsmouth", 36.8354, -76.2983],
      ["Virginia Beach", 36.8529, -75.978], ["Hampton", 37.0299, -76.3452],
      ["Newport News", 36.9788, -76.428], ["Chincoteague", 37.9332, -75.3788],
      ["Alexandria", 38.8048, -77.0469]]
  };
}());
