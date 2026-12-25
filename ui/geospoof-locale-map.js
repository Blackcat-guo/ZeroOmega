'use strict';

// P3-GEO-09：Reported Language 的 match 模式静态映射（纯本地数据，不联网）。
// 由“将要呈现给页面的伪时区”推国家/地区，再取该地的主语言标签。
// 键为 IANA 时区名（Intl 规范名），值为 BCP-47 语言标签。
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.GeoSpoofLocaleMap = api;
    root.GeoLocaleMap = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  var TIMEZONE_LOCALE = {
    // ---- 东亚 / 东南亚 ----
    'Asia/Tokyo': 'ja-JP',
    'Asia/Seoul': 'ko-KR',
    'Asia/Shanghai': 'zh-CN',
    'Asia/Chongqing': 'zh-CN',
    'Asia/Harbin': 'zh-CN',
    'Asia/Urumqi': 'zh-CN',
    'Asia/Hong_Kong': 'zh-HK',
    'Asia/Macau': 'zh-MO',
    'Asia/Taipei': 'zh-TW',
    'Asia/Singapore': 'en-SG',
    'Asia/Kuala_Lumpur': 'ms-MY',
    'Asia/Kuching': 'ms-MY',
    'Asia/Jakarta': 'id-ID',
    'Asia/Pontianak': 'id-ID',
    'Asia/Makassar': 'id-ID',
    'Asia/Jayapura': 'id-ID',
    'Asia/Bangkok': 'th-TH',
    'Asia/Ho_Chi_Minh': 'vi-VN',
    'Asia/Phnom_Penh': 'km-KH',
    'Asia/Vientiane': 'lo-LA',
    'Asia/Yangon': 'my-MM',
    'Asia/Manila': 'en-PH',
    // ---- 南亚 / 中亚 / 西亚 ----
    'Asia/Kolkata': 'en-IN',
    'Asia/Calcutta': 'en-IN',
    'Asia/Karachi': 'en-PK',
    'Asia/Dhaka': 'bn-BD',
    'Asia/Kathmandu': 'ne-NP',
    'Asia/Colombo': 'si-LK',
    'Asia/Kabul': 'fa-AF',
    'Asia/Ulaanbaatar': 'mn-MN',
    'Asia/Almaty': 'kk-KZ',
    'Asia/Qyzylorda': 'kk-KZ',
    'Asia/Tashkent': 'uz-UZ',
    'Asia/Samarkand': 'uz-UZ',
    'Asia/Bishkek': 'ky-KG',
    'Asia/Dushanbe': 'tg-TJ',
    'Asia/Ashgabat': 'tk-TM',
    'Asia/Baku': 'az-AZ',
    'Asia/Tbilisi': 'ka-GE',
    'Asia/Yerevan': 'hy-AM',
    'Asia/Tehran': 'fa-IR',
    'Asia/Baghdad': 'ar-IQ',
    'Asia/Riyadh': 'ar-SA',
    'Asia/Kuwait': 'ar-KW',
    'Asia/Qatar': 'ar-QA',
    'Asia/Bahrain': 'ar-BH',
    'Asia/Dubai': 'ar-AE',
    'Asia/Muscat': 'ar-OM',
    'Asia/Aden': 'ar-YE',
    'Asia/Amman': 'ar-JO',
    'Asia/Beirut': 'ar-LB',
    'Asia/Damascus': 'ar-SY',
    'Asia/Jerusalem': 'he-IL',
    'Asia/Tel_Aviv': 'he-IL',
    'Asia/Gaza': 'ar-PS',
    'Asia/Hebron': 'ar-PS',
    'Europe/Istanbul': 'tr-TR',
    'Asia/Istanbul': 'tr-TR',
    'Asia/Nicosia': 'el-CY',
    'Europe/Nicosia': 'el-CY',
    // ---- 欧洲 ----
    'Europe/London': 'en-GB',
    'Europe/Dublin': 'en-IE',
    'Europe/Paris': 'fr-FR',
    'Europe/Monaco': 'fr-FR',
    'Europe/Berlin': 'de-DE',
    'Europe/Vienna': 'de-AT',
    'Europe/Zurich': 'de-CH',
    'Europe/Vaduz': 'de-LI',
    'Europe/Amsterdam': 'nl-NL',
    'Europe/Brussels': 'fr-BE',
    'Europe/Luxembourg': 'fr-LU',
    'Europe/Madrid': 'es-ES',
    'Europe/Lisbon': 'pt-PT',
    'Europe/Rome': 'it-IT',
    'Europe/Vatican': 'it-IT',
    'Europe/San_Marino': 'it-IT',
    'Europe/Oslo': 'nb-NO',
    'Europe/Stockholm': 'sv-SE',
    'Europe/Copenhagen': 'da-DK',
    'Europe/Helsinki': 'fi-FI',
    'Europe/Tallinn': 'et-EE',
    'Europe/Riga': 'lv-LV',
    'Europe/Vilnius': 'lt-LT',
    'Europe/Warsaw': 'pl-PL',
    'Europe/Prague': 'cs-CZ',
    'Europe/Bratislava': 'sk-SK',
    'Europe/Budapest': 'hu-HU',
    'Europe/Bucharest': 'ro-RO',
    'Europe/Chisinau': 'ro-MD',
    'Europe/Sofia': 'bg-BG',
    'Europe/Athens': 'el-GR',
    'Europe/Zagreb': 'hr-HR',
    'Europe/Ljubljana': 'sl-SI',
    'Europe/Sarajevo': 'bs-BA',
    'Europe/Belgrade': 'sr-RS',
    'Europe/Podgorica': 'sr-ME',
    'Europe/Skopje': 'mk-MK',
    'Europe/Tirane': 'sq-AL',
    'Europe/Moscow': 'ru-RU',
    'Europe/Kaliningrad': 'ru-RU',
    'Europe/Samara': 'ru-RU',
    'Europe/Yekaterinburg': 'ru-RU',
    'Asia/Yekaterinburg': 'ru-RU',
    'Asia/Omsk': 'ru-RU',
    'Asia/Novosibirsk': 'ru-RU',
    'Asia/Krasnoyarsk': 'ru-RU',
    'Asia/Irkutsk': 'ru-RU',
    'Asia/Yakutsk': 'ru-RU',
    'Asia/Vladivostok': 'ru-RU',
    'Asia/Magadan': 'ru-RU',
    'Asia/Kamchatka': 'ru-RU',
    'Europe/Kiev': 'uk-UA',
    'Europe/Kyiv': 'uk-UA',
    'Europe/Minsk': 'be-BY',
    'Europe/Reykjavik': 'is-IS',
    'Atlantic/Reykjavik': 'is-IS',
    'Europe/Malta': 'mt-MT',
    'Europe/Andorra': 'ca-AD',
    'Europe/Isle_of_Man': 'en-GB',
    'Europe/Gibraltar': 'en-GI',
    'Europe/Jersey': 'en-JE',
    'Europe/Guernsey': 'en-GG',
    // ---- 北美 / 中美 / 加勒比 ----
    'America/New_York': 'en-US',
    'America/Chicago': 'en-US',
    'America/Denver': 'en-US',
    'America/Phoenix': 'en-US',
    'America/Los_Angeles': 'en-US',
    'America/Anchorage': 'en-US',
    'America/Juneau': 'en-US',
    'America/Detroit': 'en-US',
    'America/Indiana/Indianapolis': 'en-US',
    'America/Boise': 'en-US',
    'Pacific/Honolulu': 'en-US',
    'America/Toronto': 'en-CA',
    'America/Vancouver': 'en-CA',
    'America/Edmonton': 'en-CA',
    'America/Winnipeg': 'en-CA',
    'America/Halifax': 'en-CA',
    'America/St_Johns': 'en-CA',
    'America/Regina': 'en-CA',
    'America/Mexico_City': 'es-MX',
    'America/Monterrey': 'es-MX',
    'America/Guadalajara': 'es-MX',
    'America/Tijuana': 'es-MX',
    'America/Cancun': 'es-MX',
    'America/Guatemala': 'es-GT',
    'America/Belize': 'en-BZ',
    'America/Tegucigalpa': 'es-HN',
    'America/El_Salvador': 'es-SV',
    'America/Managua': 'es-NI',
    'America/Costa_Rica': 'es-CR',
    'America/Panama': 'es-PA',
    'America/Havana': 'es-CU',
    'America/Santo_Domingo': 'es-DO',
    'America/Port-au-Prince': 'fr-HT',
    'America/Jamaica': 'en-JM',
    'America/Puerto_Rico': 'en-PR',
    'America/Nassau': 'en-BS',
    'America/Barbados': 'en-BB',
    'America/Port_of_Spain': 'en-TT',
    // ---- 南美 ----
    'America/Bogota': 'es-CO',
    'America/Caracas': 'es-VE',
    'America/Lima': 'es-PE',
    'America/Guayaquil': 'es-EC',
    'America/Galapagos': 'es-EC',
    'America/La_Paz': 'es-BO',
    'America/Santiago': 'es-CL',
    'America/Punta_Arenas': 'es-CL',
    'America/Asuncion': 'es-PY',
    'America/Montevideo': 'es-UY',
    'America/Argentina/Buenos_Aires': 'es-AR',
    'America/Buenos_Aires': 'es-AR',
    'America/Argentina/Cordoba': 'es-AR',
    'America/Argentina/Mendoza': 'es-AR',
    'America/Sao_Paulo': 'pt-BR',
    'America/Manaus': 'pt-BR',
    'America/Belem': 'pt-BR',
    'America/Fortaleza': 'pt-BR',
    'America/Recife': 'pt-BR',
    'America/Bahia': 'pt-BR',
    'America/Cuiaba': 'pt-BR',
    'America/Campo_Grande': 'pt-BR',
    'America/Porto_Velho': 'pt-BR',
    'America/Rio_Branco': 'pt-BR',
    'America/Noronha': 'pt-BR',
    'America/Guyana': 'en-GY',
    'America/Paramaribo': 'nl-SR',
    'America/Cayenne': 'fr-GF',
    // ---- 非洲 ----
    'Africa/Cairo': 'ar-EG',
    'Africa/Casablanca': 'ar-MA',
    'Africa/El_Aaiun': 'ar-MA',
    'Africa/Algiers': 'ar-DZ',
    'Africa/Tunis': 'ar-TN',
    'Africa/Tripoli': 'ar-LY',
    'Africa/Khartoum': 'ar-SD',
    'Africa/Lagos': 'en-NG',
    'Africa/Accra': 'en-GH',
    'Africa/Abidjan': 'fr-CI',
    'Africa/Dakar': 'fr-SN',
    'Africa/Bamako': 'fr-ML',
    'Africa/Nairobi': 'en-KE',
    'Africa/Addis_Ababa': 'am-ET',
    'Africa/Asmara': 'ti-ER',
    'Africa/Dar_es_Salaam': 'sw-TZ',
    'Africa/Kampala': 'en-UG',
    'Africa/Kigali': 'rw-RW',
    'Africa/Lusaka': 'en-ZM',
    'Africa/Harare': 'en-ZW',
    'Africa/Blantyre': 'en-MW',
    'Africa/Maputo': 'pt-MZ',
    'Africa/Luanda': 'pt-AO',
    'Africa/Kinshasa': 'fr-CD',
    'Africa/Lubumbashi': 'fr-CD',
    'Africa/Brazzaville': 'fr-CG',
    'Africa/Libreville': 'fr-GA',
    'Africa/Malabo': 'es-GQ',
    'Africa/Bangui': 'fr-CF',
    'Africa/Ndjamena': 'fr-TD',
    'Africa/Porto-Novo': 'fr-BJ',
    'Africa/Ouagadougou': 'fr-BF',
    'Africa/Conakry': 'fr-GN',
    'Africa/Bissau': 'pt-GW',
    'Africa/Johannesburg': 'en-ZA',
    'Africa/Windhoek': 'en-NA',
    'Africa/Gaborone': 'en-BW',
    'Africa/Maseru': 'en-LS',
    'Africa/Mbabane': 'en-SZ',
    'Africa/Mogadishu': 'so-SO',
    'Africa/Juba': 'en-SS',
    'Africa/Djibouti': 'fr-DJ',
    'Africa/Freetown': 'en-SL',
    'Africa/Monrovia': 'en-LR',
    'Africa/Antananarivo': 'mg-MG',
    'Indian/Antananarivo': 'mg-MG',
    'Indian/Mauritius': 'en-MU',
    'Indian/Maldives': 'dv-MV',
    'Indian/Reunion': 'fr-RE',
    'Indian/Mayotte': 'fr-YT',
    'Indian/Comoro': 'ar-KM',
    'Indian/Mahe': 'en-SC',
    'Indian/Chagos': 'en-IO',
    'Indian/Christmas': 'en-CX',
    'Indian/Cocos': 'en-CC',
    // ---- 大洋洲 ----
    'Australia/Sydney': 'en-AU',
    'Australia/Melbourne': 'en-AU',
    'Australia/Brisbane': 'en-AU',
    'Australia/Perth': 'en-AU',
    'Australia/Adelaide': 'en-AU',
    'Australia/Darwin': 'en-AU',
    'Australia/Hobart': 'en-AU',
    'Australia/Eucla': 'en-AU',
    'Australia/Lord_Howe': 'en-AU',
    'Pacific/Auckland': 'en-NZ',
    'Pacific/Chatham': 'en-NZ',
    'Pacific/Fiji': 'en-FJ',
    'Pacific/Port_Moresby': 'en-PG',
    'Pacific/Noumea': 'fr-NC',
    'Pacific/Tahiti': 'fr-PF',
    'Pacific/Marquesas': 'fr-PF',
    'Pacific/Gambier': 'fr-PF',
    'Pacific/Guam': 'en-GU',
    'Pacific/Saipan': 'en-MP',
    'Pacific/Pago_Pago': 'en-AS',
    'Pacific/Nuku_alofa': 'en-TO',
    'Pacific/Tongatapu': 'en-TO',
    'Pacific/Apia': 'en-WS',
    'Pacific/Funafuti': 'en-TV',
    'Pacific/Tarawa': 'en-KI',
    'Pacific/Kiritimati': 'en-KI',
    'Pacific/Majuro': 'en-MH',
    'Pacific/Palau': 'en-PW',
    'Pacific/Nauru': 'en-NR',
    'Pacific/Efate': 'bi-VU',
    'Pacific/Guadalcanal': 'en-SB',
    'Pacific/Norfolk': 'en-NF',
    // ---- 大西洋 / 北极 ----
    'Atlantic/Azores': 'pt-PT',
    'Atlantic/Madeira': 'pt-PT',
    'Atlantic/Canary': 'es-ES',
    'Atlantic/Cape_Verde': 'pt-CV',
    'Atlantic/Faroe': 'fo-FO',
    'Atlantic/Bermuda': 'en-BM',
    'Atlantic/South_Georgia': 'en-GS',
    'Atlantic/Stanley': 'en-FK',
    'America/Scoresbysund': 'kl-GL',
    'America/Thule': 'kl-GL',
    'America/Nuuk': 'kl-GL',
    'Arctic/Longyearbyen': 'nb-NO',
    // ---- D2 细化：补齐 ICU 418 个时区的 IANA → 地区主语言（优先于偏移兜底） ----
    'Africa/Asmera': 'ti-ER',
    'Africa/Banjul': 'en-GM',
    'Africa/Bujumbura': 'fr-BI',
    'Africa/Ceuta': 'es-ES',
    'Africa/Douala': 'fr-CM',
    'Africa/Lome': 'fr-TG',
    'Africa/Niamey': 'fr-NE',
    'Africa/Nouakchott': 'ar-MR',
    'Africa/Sao_Tome': 'pt-ST',
    'America/Adak': 'en-US',
    'America/Anguilla': 'en-AI',
    'America/Antigua': 'en-AG',
    'America/Araguaina': 'pt-BR',
    'America/Argentina/La_Rioja': 'es-AR',
    'America/Argentina/Rio_Gallegos': 'es-AR',
    'America/Argentina/Salta': 'es-AR',
    'America/Argentina/San_Juan': 'es-AR',
    'America/Argentina/San_Luis': 'es-AR',
    'America/Argentina/Tucuman': 'es-AR',
    'America/Argentina/Ushuaia': 'es-AR',
    'America/Aruba': 'nl-AW',
    'America/Bahia_Banderas': 'es-MX',
    'America/Blanc-Sablon': 'en-CA',
    'America/Boa_Vista': 'pt-BR',
    'America/Cambridge_Bay': 'en-CA',
    'America/Catamarca': 'es-AR',
    'America/Cayman': 'en-KY',
    'America/Chihuahua': 'es-MX',
    'America/Ciudad_Juarez': 'es-MX',
    'America/Coral_Harbour': 'en-CA',
    'America/Cordoba': 'es-AR',
    'America/Coyhaique': 'es-CL',
    'America/Creston': 'en-CA',
    'America/Curacao': 'nl-CW',
    'America/Danmarkshavn': 'kl-GL',
    'America/Dawson': 'en-CA',
    'America/Dawson_Creek': 'en-CA',
    'America/Dominica': 'en-DM',
    'America/Eirunepe': 'pt-BR',
    'America/Fort_Nelson': 'en-CA',
    'America/Glace_Bay': 'en-CA',
    'America/Godthab': 'kl-GL',
    'America/Goose_Bay': 'en-CA',
    'America/Grand_Turk': 'en-TC',
    'America/Grenada': 'en-GD',
    'America/Guadeloupe': 'fr-GP',
    'America/Hermosillo': 'es-MX',
    'America/Indiana/Knox': 'en-US',
    'America/Indiana/Marengo': 'en-US',
    'America/Indiana/Petersburg': 'en-US',
    'America/Indiana/Tell_City': 'en-US',
    'America/Indiana/Vevay': 'en-US',
    'America/Indiana/Vincennes': 'en-US',
    'America/Indiana/Winamac': 'en-US',
    'America/Indianapolis': 'en-US',
    'America/Inuvik': 'en-CA',
    'America/Iqaluit': 'en-CA',
    'America/Jujuy': 'es-AR',
    'America/Kentucky/Monticello': 'en-US',
    'America/Kralendijk': 'nl-BQ',
    'America/Louisville': 'en-US',
    'America/Lower_Princes': 'nl-SX',
    'America/Maceio': 'pt-BR',
    'America/Marigot': 'fr-MF',
    'America/Martinique': 'fr-MQ',
    'America/Matamoros': 'es-MX',
    'America/Mazatlan': 'es-MX',
    'America/Mendoza': 'es-AR',
    'America/Menominee': 'en-US',
    'America/Merida': 'es-MX',
    'America/Metlakatla': 'en-US',
    'America/Miquelon': 'fr-PM',
    'America/Moncton': 'en-CA',
    'America/Montserrat': 'en-MS',
    'America/Nome': 'en-US',
    'America/North_Dakota/Beulah': 'en-US',
    'America/North_Dakota/Center': 'en-US',
    'America/North_Dakota/New_Salem': 'en-US',
    'America/Ojinaga': 'es-MX',
    'America/Rankin_Inlet': 'en-CA',
    'America/Resolute': 'en-CA',
    'America/Santarem': 'pt-BR',
    'America/Sitka': 'en-US',
    'America/St_Barthelemy': 'fr-BL',
    'America/St_Kitts': 'en-KN',
    'America/St_Lucia': 'en-LC',
    'America/St_Thomas': 'en-VI',
    'America/St_Vincent': 'en-VC',
    'America/Swift_Current': 'en-CA',
    'America/Tortola': 'en-VG',
    'America/Whitehorse': 'en-CA',
    'America/Yakutat': 'en-US',
    'Antarctica/Casey': 'en-AQ',
    'Antarctica/Davis': 'en-AQ',
    'Antarctica/DumontDUrville': 'fr-AQ',
    'Antarctica/Macquarie': 'en-AU',
    'Antarctica/Mawson': 'en-AQ',
    'Antarctica/McMurdo': 'en-NZ',
    'Antarctica/Palmer': 'es-CL',
    'Antarctica/Rothera': 'en-AQ',
    'Antarctica/Syowa': 'en-AQ',
    'Antarctica/Troll': 'nb-NO',
    'Antarctica/Vostok': 'en-AQ',
    'Asia/Anadyr': 'ru-RU',
    'Asia/Aqtau': 'kk-KZ',
    'Asia/Aqtobe': 'kk-KZ',
    'Asia/Atyrau': 'kk-KZ',
    'Asia/Barnaul': 'ru-RU',
    'Asia/Brunei': 'ms-BN',
    'Asia/Chita': 'ru-RU',
    'Asia/Dili': 'pt-TL',
    'Asia/Famagusta': 'el-CY',
    'Asia/Hovd': 'mn-MN',
    'Asia/Katmandu': 'ne-NP',
    'Asia/Khandyga': 'ru-RU',
    'Asia/Novokuznetsk': 'ru-RU',
    'Asia/Oral': 'kk-KZ',
    'Asia/Pyongyang': 'ko-KP',
    'Asia/Qostanay': 'kk-KZ',
    'Asia/Rangoon': 'my-MM',
    'Asia/Saigon': 'vi-VN',
    'Asia/Sakhalin': 'ru-RU',
    'Asia/Srednekolymsk': 'ru-RU',
    'Asia/Thimphu': 'dz-BT',
    'Asia/Tomsk': 'ru-RU',
    'Asia/Ust-Nera': 'ru-RU',
    'Atlantic/Faeroe': 'fo-FO',
    'Atlantic/St_Helena': 'en-SH',
    'Australia/Broken_Hill': 'en-AU',
    'Australia/Lindeman': 'en-AU',
    'Europe/Astrakhan': 'ru-RU',
    'Europe/Busingen': 'de-DE',
    'Europe/Kirov': 'ru-RU',
    'Europe/Mariehamn': 'sv-AX',
    'Europe/Saratov': 'ru-RU',
    'Europe/Simferopol': 'uk-UA',
    'Europe/Ulyanovsk': 'ru-RU',
    'Europe/Volgograd': 'ru-RU',
    'Indian/Kerguelen': 'fr-TF',
    'Pacific/Bougainville': 'en-PG',
    'Pacific/Easter': 'es-CL',
    'Pacific/Enderbury': 'en-KI',
    'Pacific/Fakaofo': 'en-TK',
    'Pacific/Galapagos': 'es-EC',
    'Pacific/Kosrae': 'en-FM',
    'Pacific/Kwajalein': 'en-MH',
    'Pacific/Midway': 'en-UM',
    'Pacific/Niue': 'en-NU',
    'Pacific/Pitcairn': 'en-PN',
    'Pacific/Ponape': 'en-FM',
    'Pacific/Rarotonga': 'en-CK',
    'Pacific/Truk': 'en-FM',
    'Pacific/Wake': 'en-UM',
    'Pacific/Wallis': 'fr-WF'
  };

  // 常见旧名/别名 → 规范名（Intl 现代输出用规范名，用户手填可能用旧名）。
  var TIMEZONE_ALIASES = {
    'US/Eastern': 'America/New_York',
    'US/Central': 'America/Chicago',
    'US/Mountain': 'America/Denver',
    'US/Pacific': 'America/Los_Angeles',
    'US/Alaska': 'America/Anchorage',
    'US/Hawaii': 'Pacific/Honolulu',
    'Canada/Eastern': 'America/Toronto',
    'Canada/Pacific': 'America/Vancouver',
    'Brazil/East': 'America/Sao_Paulo',
    'Mexico/General': 'America/Mexico_City',
    'Japan': 'Asia/Tokyo',
    'Singapore': 'Asia/Singapore',
    'Hongkong': 'Asia/Hong_Kong',
    'ROC': 'Asia/Taipei',
    'PRC': 'Asia/Shanghai',
    'GB': 'Europe/London',
    'GB-Eire': 'Europe/London',
    'Eire': 'Europe/Dublin',
    'Egypt': 'Africa/Cairo',
    'Israel': 'Asia/Jerusalem',
    'Turkey': 'Europe/Istanbul',
    'Iran': 'Asia/Tehran',
    'Poland': 'Europe/Warsaw',
    'Portugal': 'Europe/Lisbon',
    'Iceland': 'Atlantic/Reykjavik',
    'GMT0': 'Etc/GMT',
    'UTC': 'Etc/UTC',
    'Zulu': 'Etc/UTC',
    'Universal': 'Etc/UTC'
  };

  // 整小时偏移（分钟，东经为正）→ 代表性 IANA 时区。
  // 只用于没有 IANA 时区名、仅有 tzOffset（小时，含小数）的场景；
  // 同一偏移对应多个国家时取人口/使用面最广的代表。
  var OFFSET_ZONE = {
    '-600': 'Pacific/Honolulu',
    '-540': 'America/Anchorage',
    '-480': 'America/Los_Angeles',
    '-420': 'America/Denver',
    '-360': 'America/Chicago',
    '-300': 'America/New_York',
    '-240': 'America/Halifax',
    '-180': 'America/Sao_Paulo',
    '-120': 'America/Noronha',
    '-60': 'Atlantic/Azores',
    '0': 'Europe/London',
    '60': 'Europe/Paris',
    '120': 'Europe/Athens',
    '180': 'Europe/Moscow',
    '240': 'Asia/Dubai',
    '300': 'Asia/Karachi',
    '330': 'Asia/Kolkata',
    '345': 'Asia/Kathmandu',
    '360': 'Asia/Dhaka',
    '390': 'Asia/Yangon',
    '420': 'Asia/Bangkok',
    '480': 'Asia/Shanghai',
    '525': 'Australia/Eucla',
    '540': 'Asia/Tokyo',
    '570': 'Australia/Darwin',
    '600': 'Australia/Sydney',
    '660': 'Pacific/Noumea',
    '720': 'Pacific/Auckland',
    '780': 'Pacific/Tongatapu',
    '840': 'Pacific/Kiritimati'
  };

  function own(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function normalizeTimezone(tz) {
    if (typeof tz !== 'string') return '';
    var text = tz.trim();
    if (!text || text.length > 64) return '';
    if (!/^[A-Za-z][A-Za-z0-9_+\-]*(\/[A-Za-z0-9_+\-]+)*$/.test(text)) return '';
    return text;
  }

  function canonicalTimezone(tz) {
    var name = normalizeTimezone(tz);
    if (!name) return '';
    if (own(TIMEZONE_LOCALE, name)) return name;
    if (own(TIMEZONE_ALIASES, name)) return TIMEZONE_ALIASES[name];
    // 大小写不敏感的规范名回查（限定在已有表中查找，未知名字不猜测）。
    var lower = name.toLowerCase();
    for (var key in TIMEZONE_LOCALE) {
      if (own(TIMEZONE_LOCALE, key) && key.toLowerCase() === lower) return key;
    }
    for (var alias in TIMEZONE_ALIASES) {
      if (own(TIMEZONE_ALIASES, alias) && alias.toLowerCase() === lower) return TIMEZONE_ALIASES[alias];
    }
    // D2 细化：静态表未收录时，用引擎 ICU 规范化（Asia/Kolkata → Asia/Calcutta 等）后再查表；
    // 仅接受引擎认识的 IANA 名，未知名字仍返回 ''（不猜测、不联网）。
    var canonical = canonicalIanaName(name);
    if (canonical) {
      if (own(TIMEZONE_LOCALE, canonical)) return canonical;
      var cl = canonical.toLowerCase();
      for (var k2 in TIMEZONE_LOCALE) {
        if (own(TIMEZONE_LOCALE, k2) && k2.toLowerCase() === cl) return k2;
      }
    }
    return '';
  }

  // 引擎 ICU 规范化：只接受地区/城市型 IANA 名（Etc/GMT±N 与数字偏移不算 IANA 主语言依据）。
  function isFixedZoneId(name) {
    return /^etc\//i.test(name) || /^(?:UTC|GMT)$/i.test(name) || /^[+-]?\d/.test(name);
  }

  function canonicalIanaName(name) {
    if (typeof name !== 'string' || !name || isFixedZoneId(name)) return '';
    try {
      if (typeof Intl === 'undefined' || typeof Intl.DateTimeFormat !== 'function') return '';
      var ro = new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions();
      var canon = ro && typeof ro.timeZone === 'string' ? ro.timeZone : '';
      return canon || '';
    } catch (e) { return ''; }
  }

  // 未知时区返回 ''（调用方据此不改写语言）。
  function localeForTimezone(tz) {
    var name = canonicalTimezone(tz);
    if (!name || !own(TIMEZONE_LOCALE, name)) return '';
    return TIMEZONE_LOCALE[name];
  }

  // IANA 是否为引擎认识的真实地区时区（不是 Etc/GMT±N / 纯偏移）；供时区模型判断配置能否走 IANA 路径。
  function isKnownIanaZone(tz) {
    if (typeof tz !== 'string') return false;
    var name = normalizeTimezone(tz);
    if (!name || isFixedZoneId(name)) return false;
    try {
      if (typeof Intl === 'undefined' || typeof Intl.DateTimeFormat !== 'function') return false;
      new Intl.DateTimeFormat('en-US', { timeZone: name });
      return true;
    } catch (e) { return false; }
  }

  // tzOffset 单位与 geoSpoof 配置一致：小时（东经为正，可带小数，如 5.5、-3.5）。
  function localeForOffset(tzOffsetHours) {
    var hours = Number(tzOffsetHours);
    if (!isFinite(hours)) return '';
    var minutes = Math.round(hours * 60);
    var zone = OFFSET_ZONE[String(minutes)];
    if (!zone) return '';
    return localeForTimezone(zone);
  }

  // 优先用明确给出的 IANA 时区（站点位置可带 timezone），否则按偏移推断。
  // 两者都推不出时返回 ''。
  function resolveLocale(opts) {
    opts = opts && typeof opts === 'object' ? opts : {};
    var byZone = localeForTimezone(opts.timezone);
    if (byZone) return byZone;
    if (opts.tzOffset != null) return localeForOffset(opts.tzOffset);
    return '';
  }

  return {
    TIMEZONE_LOCALE: TIMEZONE_LOCALE,
    TIMEZONE_ALIASES: TIMEZONE_ALIASES,
    OFFSET_ZONE: OFFSET_ZONE,
    normalizeTimezone: normalizeTimezone,
    canonicalTimezone: canonicalTimezone,
    canonicalIanaName: canonicalIanaName,
    isKnownIanaZone: isKnownIanaZone,
    localeForTimezone: localeForTimezone,
    localeForOffset: localeForOffset,
    resolveLocale: resolveLocale
  };
});
