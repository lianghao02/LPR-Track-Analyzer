/* 車行軌跡手帳 — 時間過濾、多選小時、跨夜場次日、車號彙總、熱點處所與伴隨共現分析引擎 */
(function (root) {
    'use strict';

    // 高反差鋼筆墨水色票（前 6 色優先分配給高頻車輛，在柔和地圖上對比度最佳）
    const PLATE_PALETTE = [
        '#1E4E79', // 濃靛藍
        '#A62E2E', // 深酒紅
        '#1F6E43', // 墨松綠
        '#6A327A', // 深梅紫
        '#0E7490', // 海青藍
        '#9A4D16', // 深焦糖
        '#B03A5B', // 茜紅
        '#4C6B1F', // 苔蘚綠
        '#3D4A9E', // 群青藍
        '#8A4B38', // 磚褐
        '#2B7A78', // 青瓷
        '#7C5A1E'  // 琥珀褐
    ];

    function pad2(n) {
        return String(n).padStart(2, '0');
    }

    function normalizePlateToken(raw) {
        return String(raw ?? '')
            .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
            .replace(/\u3000/g, ' ')
            .trim()
            .toUpperCase()
            .replace(/[\s\-‐‑‒–—―−_]+/g, '');
    }

    /**
     * 解析關鍵字字串：
     * - 含逗號／頓號／分號／直線／換行時，各段以 OR（聯集）比對
     * - 空白分隔且全部詞皆為英數連字號格式（如 "AAA1111 BB2222"）時，視為多車號 OR 查詢
     * - 其餘（如 "新化 忠孝路"）維持空白 AND 查詢
     */
    function parseKeywordQuery(rawKeyword) {
        const text = String(rawKeyword || '')
            .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
            .replace(/\u3000/g, ' ')
            .trim();
        if (!text) return { mode: 'empty', groups: [] };

        const hasExplicitOr = /[,、，;；|\r\n]/.test(text);
        if (hasExplicitOr) {
            const groups = text
                .split(/[,、，;；|\r\n]+/)
                .map((seg) => seg.trim().split(/\s+/).filter(Boolean))
                .filter((g) => g.length > 0);
            return { mode: 'or-groups', groups };
        }

        const tokens = text.split(/\s+/).filter(Boolean);
        const plateLikeRe = /^[A-Za-z0-9\-‐‑‒–—―−_]+$/;
        if (
            tokens.length >= 2 &&
            tokens.every((t) => plateLikeRe.test(t) && normalizePlateToken(t).length >= 2)
        ) {
            return {
                mode: 'or-plates',
                groups: tokens.map((t) => [t])
            };
        }

        return { mode: 'and', groups: [tokens] };
    }

    function matchSingleTerm(rec, term) {
        const lowerTerm = term.toLowerCase();
        const haystack = `${rec.plate} ${rec.rawPlate || ''} ${rec.placeName} ${rec.rawRemark} ${rec.source}`.toLowerCase();
        if (haystack.includes(lowerTerm)) return true;
        const cleanTerm = normalizePlateToken(term);
        if (cleanTerm.length >= 2 && rec.plate && rec.plate.includes(cleanTerm)) {
            return true;
        }
        return false;
    }

    function matchesKeywordQuery(rec, parsedQuery) {
        if (!parsedQuery || parsedQuery.groups.length === 0) return true;
        return parsedQuery.groups.some((andTerms) =>
            andTerms.every((term) => matchSingleTerm(rec, term))
        );
    }

    function haversineMeters(lat1, lng1, lat2, lng2) {
        const R = 6371000;
        const toRad = (d) => (d * Math.PI) / 180;
        const dLat = toRad(lat2 - lat1);
        const dLng = toRad(lng2 - lng1);
        const a =
            Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
            Math.sin(dLng / 2) * Math.sin(dLng / 2);
        return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    function parseHHMM(str) {
        if (!str || typeof str !== 'string') return null;
        const m = str.trim().match(/^(\d{1,2}):(\d{2})$/);
        if (!m) return null;
        const hh = parseInt(m[1], 10);
        const mm = parseInt(m[2], 10);
        if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
        return hh * 60 + mm;
    }

    /**
     * 依出現頻率由高到低分配固定車號色票，確保高頻主角車輛優先獲得最高辨識度深色
     */
    function assignPlateColors(records) {
        const freq = new Map();
        for (const r of records) {
            freq.set(r.plate, (freq.get(r.plate) || 0) + 1);
        }
        const sorted = Array.from(freq.entries())
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .map(([plate]) => plate);
        const colorMap = new Map();
        sorted.forEach((plate, idx) => {
            colorMap.set(plate, PLATE_PALETTE[idx % PLATE_PALETTE.length]);
        });
        return colorMap;
    }

    function isMinuteInWindow(minuteOfDay, startMin, endMin) {
        if (startMin === null || endMin === null) return true;
        const endInclusive = endMin + 59 / 60;
        if (startMin <= endMin) {
            return minuteOfDay >= startMin && minuteOfDay <= endInclusive;
        }
        return minuteOfDay >= startMin || minuteOfDay <= endInclusive;
    }

    function isHourInWindow(hour, startMin, endMin) {
        if (startMin === null || endMin === null) return true;
        const hStart = hour * 60;
        const hEnd = hour * 60 + 59;
        if (startMin <= endMin) {
            return hEnd >= startMin && hStart <= endMin;
        }
        return hEnd >= startMin || hStart <= endMin;
    }

    function isOvernightFilter(opts) {
        if (opts && opts.selectedHours && opts.selectedHours.size > 0) return false;
        const sMin = parseHHMM(opts && opts.startTime);
        const eMin = parseHHMM(opts && opts.endTime);
        return sMin !== null && eMin !== null && sMin > eMin;
    }

    /**
     * 計算紀錄的歸屬日期（跨午夜時段將凌晨歸入前一晚，讓單晚軌跡連續且天數／晚數一致）
     */
    function getRecordDayBucket(rec, opts) {
        const overnight = isOvernightFilter(opts);
        if (!overnight) {
            return {
                key: rec.isoDate,
                shortLabel: rec.rocDate.slice(rec.rocDate.indexOf('/') + 1),
                fullLabel: rec.rocDate,
                isOvernight: false
            };
        }

        const endMin = parseHHMM(opts.endTime);
        const endInclusive = endMin + 59 / 60;
        if (rec.minuteOfDay <= endInclusive) {
            const d = new Date(
                rec.adYear,
                parseInt(rec.isoDate.slice(5, 7), 10) - 1,
                parseInt(rec.isoDate.slice(8, 10), 10)
            );
            d.setDate(d.getDate() - 1);
            const y = d.getFullYear();
            const m = pad2(d.getMonth() + 1);
            const day = pad2(d.getDate());
            const rocY = y - 1911;
            return {
                key: `${y}-${m}-${day}`,
                shortLabel: `${m}/${day}夜`,
                fullLabel: `${rocY}/${m}/${day} 晚間起`,
                isOvernight: true
            };
        }

        const shortMD = rec.rocDate.slice(rec.rocDate.indexOf('/') + 1);
        return {
            key: rec.isoDate,
            shortLabel: `${shortMD}夜`,
            fullLabel: `${rec.rocDate} 晚間起`,
            isOvernight: true
        };
    }

    function summarizeDayBuckets(records, opts) {
        const map = new Map();
        for (const rec of records) {
            const b = getRecordDayBucket(rec, opts);
            let entry = map.get(b.key);
            if (!entry) {
                entry = {
                    key: b.key,
                    shortLabel: b.shortLabel,
                    fullLabel: b.fullLabel,
                    isOvernight: b.isOvernight,
                    count: 0,
                    plates: new Set()
                };
                map.set(b.key, entry);
            }
            entry.count++;
            entry.plates.add(rec.plate);
        }
        return Array.from(map.values())
            .sort((a, b) => a.key.localeCompare(b.key))
            .map((e) => ({
                key: e.key,
                shortLabel: e.shortLabel,
                fullLabel: e.fullLabel,
                isOvernight: e.isOvernight,
                count: e.count,
                vehicleCount: e.plates.size
            }));
    }

    const DEDUP_DISTANCE_METERS = 40;

    function hasValidCoord(rec) {
        return Boolean(
            rec &&
            rec.lat !== null && rec.lng !== null &&
            Number.isFinite(rec.lat) && Number.isFinite(rec.lng)
        );
    }

    function hasKnownLocation(rec) {
        return Boolean(rec && (hasValidCoord(rec) || rec.hasOriginalRemark));
    }

    /**
     * 兩筆紀錄的空間匹配判定：
     * - 任一筆位置未知（無座標且無原始備註）→ false
     * - 雙邊皆有座標 → 嚴格依實際距離 <= maxMeters（不因同名繞過距離檢查）
     * - 僅單邊或雙邊缺座標 → 僅雙邊皆有原始備註且完全同名時視為同點
     */
    function isSpatiallyMatched(a, b, maxMeters) {
        if (!hasKnownLocation(a) || !hasKnownLocation(b)) return false;
        if (hasValidCoord(a) && hasValidCoord(b)) {
            if (maxMeters <= 0) {
                return a.lat === b.lat && a.lng === b.lng;
            }
            const degPad = maxMeters / 90000 + 0.001;
            if (Math.abs(a.lat - b.lat) > degPad || Math.abs(a.lng - b.lng) > degPad) {
                return false;
            }
            return haversineMeters(a.lat, a.lng, b.lat, b.lng) <= maxMeters;
        }
        return Boolean(a.hasOriginalRemark && b.hasOriginalRemark && a.rawRemark === b.rawRemark);
    }

    function pickRepresentativeCoord(records) {
        const pts = [];
        for (const r of records || []) {
            if (hasValidCoord(r)) pts.push(r);
        }
        if (pts.length === 0) return { lat: null, lng: null };
        if (pts.length === 1) return { lat: pts[0].lat, lng: pts[0].lng };
        let latSum = 0;
        let lngSum = 0;
        for (const p of pts) {
            latSum += p.lat;
            lngSum += p.lng;
        }
        const cLat = latSum / pts.length;
        const cLng = lngSum / pts.length;
        let best = pts[0];
        let bestDist = Infinity;
        for (const p of pts) {
            const d = haversineMeters(p.lat, p.lng, cLat, cLng);
            if (d < bestDist || (d === bestDist && (p.lat < best.lat || (p.lat === best.lat && p.lng < best.lng)))) {
                bestDist = d;
                best = p;
            }
        }
        return { lat: best.lat, lng: best.lng };
    }

    function getRecordContentFingerprint(r) {
        const rawPlate = r.rawPlate !== undefined && r.rawPlate !== null ? String(r.rawPlate) : String(r.plate || '');
        const source = String(r.source || '');
        const rawRemark = String(r.rawRemark || '');
        const coord = `${r.lat ?? ''},${r.lng ?? ''}`;
        return `${rawPlate}|${r.timestamp}|${source}|${rawRemark}|${coord}`;
    }

    function compareRecordsStable(a, b) {
        if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
        const cmpStr = (x, y) => String(x || '').localeCompare(String(y || ''));
        return (
            cmpStr(a.plate, b.plate) ||
            cmpStr(a.rawPlate, b.rawPlate) ||
            cmpStr(a.source, b.source) ||
            cmpStr(a.rawRemark, b.rawRemark) ||
            ((a.lat ?? -999) - (b.lat ?? -999)) ||
            ((a.lng ?? -999) - (b.lng ?? -999)) ||
            cmpStr(a.fileName, b.fileName) ||
            cmpStr(a.sheetName, b.sheetName) ||
            ((a.sourceRow ?? 0) - (b.sourceRow ?? 0)) ||
            cmpStr(a.id, b.id)
        );
    }

    function extractSourceRefs(rec) {
        if (Array.isArray(rec.sourceRefs) && rec.sourceRefs.length > 0) {
            return rec.sourceRefs;
        }
        return [{
            fileName: String(rec.fileName || ''),
            sheetName: String(rec.sheetName || ''),
            sourceRow: rec.sourceRow ?? null,
            seq: String(rec.seq || '')
        }];
    }

    function mergeSourceRefs(refsA, refsB) {
        const map = new Map();
        for (const ref of [...refsA, ...refsB]) {
            const key = `${ref.fileName}|${ref.sheetName}|${ref.sourceRow ?? ''}|${ref.seq}`;
            if (!map.has(key)) map.set(key, ref);
        }
        return Array.from(map.values()).sort((a, b) =>
            String(a.fileName).localeCompare(String(b.fileName)) ||
            String(a.sheetName).localeCompare(String(b.sheetName)) ||
            ((a.sourceRow ?? 0) - (b.sourceRow ?? 0)) ||
            String(a.seq).localeCompare(String(b.seq))
        );
    }

    /**
     * 統一匯入與追加去重（順序無關、保留原車號與來源差異，並保留來源追溯）
     */
    function mergeUniqueRecords(existingRecords, newRecords, onDuplicate) {
        const existingList = Array.isArray(existingRecords) ? existingRecords : [];
        const newList = Array.isArray(newRecords) ? newRecords : [];
        const byFp = new Map();

        const upsert = (r) => {
            const fp = getRecordContentFingerprint(r);
            const incomingRefs = extractSourceRefs(r);
            const cur = byFp.get(fp);
            if (!cur) {
                byFp.set(fp, {
                    ...r,
                    sourceRefs: mergeSourceRefs(incomingRefs, [])
                });
                return false;
            }
            const mergedRefs = mergeSourceRefs(cur.sourceRefs, incomingRefs);
            const rWins = compareRecordsStable(r, cur) < 0;
            const preferred = rWins ? r : cur;
            const dropped = rWins ? cur : r;
            if (onDuplicate) onDuplicate(preferred, dropped);
            byFp.set(fp, {
                ...preferred,
                sourceRefs: mergedRefs
            });
            return true;
        };

        for (const r of existingList) upsert(r);
        const beforeCount = byFp.size;

        for (const r of newList) upsert(r);

        const result = Array.from(byFp.values()).sort(compareRecordsStable);
        const added = byFp.size - beforeCount;
        const totalInput = existingList.length + newList.length;
        const duplicatesSkipped = totalInput - result.length;
        return { records: result, added, duplicatesSkipped, totalInput };
    }

    function deduplicateRecords(records, dedupSeconds, onDuplicate) {
        if (!dedupSeconds || dedupSeconds <= 0 || records.length <= 1) {
            return { records: records.slice(), removed: 0, nameOnlyRemoved: 0 };
        }
        const sorted = records.slice().sort(compareRecordsStable);
        const lastByPlate = new Map();
        const kept = [];
        let removed = 0;
        let nameOnlyRemoved = 0;
        const thresholdMs = dedupSeconds * 1000;

        for (const rec of sorted) {
            const prevList = lastByPlate.get(rec.plate);
            let duplicateOf = null;
            let matchedByNameOnly = false;
            if (prevList && hasKnownLocation(rec)) {
                for (let i = prevList.length - 1; i >= 0; i--) {
                    const prev = prevList[i];
                    if (rec.timestamp - prev.timestamp > thresholdMs) break;
                    if (!hasKnownLocation(prev)) continue;

                    if (hasValidCoord(rec) && hasValidCoord(prev)) {
                        // 雙邊皆有座標：嚴格依實距 <= 40m 判斷，同名遠點絕不去重
                        if (
                            Math.abs(rec.lat - prev.lat) < 0.0006 &&
                            Math.abs(rec.lng - prev.lng) < 0.0006 &&
                            haversineMeters(rec.lat, rec.lng, prev.lat, prev.lng) <= DEDUP_DISTANCE_METERS
                        ) {
                            duplicateOf = prev;
                            break;
                        }
                    } else if (rec.hasOriginalRemark && prev.hasOriginalRemark && rec.rawRemark === prev.rawRemark) {
                        // 僅單邊或雙邊缺座標但皆具同名原始備註：依名稱去重並記錄依據
                        duplicateOf = prev;
                        matchedByNameOnly = true;
                        break;
                    }
                }
            }
            if (duplicateOf) {
                if (onDuplicate) onDuplicate(duplicateOf, rec, matchedByNameOnly);
                removed++;
                if (matchedByNameOnly) nameOnlyRemoved++;
            } else {
                kept.push(rec);
                if (!lastByPlate.has(rec.plate)) lastByPlate.set(rec.plate, []);
                lastByPlate.get(rec.plate).push(rec);
            }
        }
        return { records: kept, removed, nameOnlyRemoved };
    }

    function filterRecords(allRecords, options) {
        const opts = options || {};
        const hasCustomHours = opts.selectedHours instanceof Set && opts.selectedHours.size > 0;
        const startMin = parseHHMM(opts.startTime);
        const endMin = parseHHMM(opts.endTime);
        const selectedDays = opts.selectedDays instanceof Set ? opts.selectedDays : new Set(opts.selectedDays || []);
        const skipTimeFilter = Boolean(opts.skipTimeFilter || opts.skipDailyWindow);
        const skipDayFilter = Boolean(opts.skipDayFilter);
        const excluded = opts.excludedPlates instanceof Set ? opts.excludedPlates : new Set(opts.excludedPlates || []);
        const included = opts.includePlates
            ? (opts.includePlates instanceof Set ? opts.includePlates : new Set(opts.includePlates))
            : null;
        const hasIncludePlates = Boolean(included && included.size > 0);
        const parsedQuery = parseKeywordQuery(opts.keyword);

        const matched = [];
        for (const rec of allRecords) {
            if (excluded.has(rec.plate)) continue;
            if (hasIncludePlates && !included.has(rec.plate)) continue;

            if (parsedQuery.groups.length > 0 && !matchesKeywordQuery(rec, parsedQuery)) {
                continue;
            }

            if (!skipTimeFilter) {
                if (hasCustomHours) {
                    if (!opts.selectedHours.has(rec.hour)) continue;
                } else {
                    if (!isMinuteInWindow(rec.minuteOfDay, startMin, endMin)) continue;
                }
            }

            if (!skipDayFilter && selectedDays.size > 0) {
                const bucket = getRecordDayBucket(rec, opts);
                if (!selectedDays.has(bucket.key)) continue;
            }

            matched.push(rec);
        }

        const dedupSec = opts.enableDedup ? Math.max(0, Number(opts.dedupSeconds) || 0) : 0;
        return deduplicateRecords(matched, dedupSec, opts.onDuplicate);
    }

    function computeHourlyDistribution(records) {
        const hours = Array.from({ length: 24 }, (_, h) => ({
            hour: h,
            count: 0,
            plates: new Set()
        }));
        for (const r of records) {
            const bucket = hours[r.hour];
            if (!bucket) continue;
            bucket.count++;
            bucket.plates.add(r.plate);
        }
        return hours.map((b) => ({
            hour: b.hour,
            count: b.count,
            vehicleCount: b.plates.size
        }));
    }

    /**
     * 依車號彙總統計（跨夜模式自動以場次日計算「晚數」，不再把單晚誤算成 2 天）
     */
    function summarizeByVehicle(records, colorMap, sortBy, filterOpts) {
        const groups = new Map();
        const overnight = isOvernightFilter(filterOpts);
        const dayUnit = overnight ? '晚' : '天';

        for (const rec of records) {
            let g = groups.get(rec.plate);
            if (!g) {
                g = {
                    plate: rec.plate,
                    color: (colorMap && colorMap.get(rec.plate)) || PLATE_PALETTE[0],
                    count: 0,
                    daysSet: new Set(),
                    placeCounts: new Map(),
                    hourCounts: new Array(24).fill(0),
                    records: []
                };
                groups.set(rec.plate, g);
            }
            g.count++;
            const bucket = filterOpts ? getRecordDayBucket(rec, filterOpts) : { key: rec.rocDate };
            g.daysSet.add(bucket.key);
            g.placeCounts.set(rec.placeName, (g.placeCounts.get(rec.placeName) || 0) + 1);
            g.hourCounts[rec.hour]++;
            g.records.push(rec);
        }

        const list = [];
        for (const g of groups.values()) {
            g.records.sort((a, b) => a.timestamp - b.timestamp);
            const topPlaces = Array.from(g.placeCounts.entries())
                .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hant'))
                .map(([name, count]) => ({ name, count }));

            let peakHour = 0;
            let peakVal = -1;
            for (let h = 0; h < 24; h++) {
                if (g.hourCounts[h] > peakVal) {
                    peakVal = g.hourCounts[h];
                    peakHour = h;
                }
            }

            list.push({
                plate: g.plate,
                color: g.color,
                count: g.count,
                days: g.daysSet.size,
                dayUnit,
                dateList: Array.from(g.daysSet).sort(),
                placeCount: g.placeCounts.size,
                topPlaces: topPlaces.slice(0, 3),
                allPlaces: topPlaces,
                peakHour,
                peakHourLabel: `${pad2(peakHour)}:00–${pad2(peakHour)}:59`,
                firstTime: g.records[0].rocDateTime,
                lastTime: g.records[g.records.length - 1].rocDateTime,
                records: g.records
            });
        }

        const mode = sortBy || 'count';
        list.sort((a, b) => {
            if (mode === 'days') return b.days - a.days || b.count - a.count || a.plate.localeCompare(b.plate);
            if (mode === 'places') return b.placeCount - a.placeCount || b.count - a.count || a.plate.localeCompare(b.plate);
            if (mode === 'plate') return a.plate.localeCompare(b.plate);
            return b.count - a.count || b.days - a.days || a.plate.localeCompare(b.plate);
        });

        return list;
    }

    function summarizeHotspots(records, colorMap, sortBy, filterOpts) {
        const groups = new Map();
        const overnight = isOvernightFilter(filterOpts);
        const dayUnit = overnight ? '晚' : '天';

        for (const rec of records) {
            let g = groups.get(rec.placeKey);
            if (!g) {
                g = {
                    placeKey: rec.placeKey,
                    name: rec.placeName,
                    hasOriginalRemark: rec.hasOriginalRemark,
                    latSum: 0,
                    lngSum: 0,
                    coordCnt: 0,
                    count: 0,
                    daysSet: new Set(),
                    plateCounts: new Map(),
                    records: []
                };
                groups.set(rec.placeKey, g);
            }
            if (rec.hasOriginalRemark && !g.hasOriginalRemark) {
                g.name = rec.rawRemark;
                g.hasOriginalRemark = true;
            }
            if (rec.lat !== null && rec.lng !== null) {
                g.latSum += rec.lat;
                g.lngSum += rec.lng;
                g.coordCnt++;
            }
            g.count++;
            const bucket = filterOpts ? getRecordDayBucket(rec, filterOpts) : { key: rec.rocDate };
            g.daysSet.add(bucket.key);
            g.plateCounts.set(rec.plate, (g.plateCounts.get(rec.plate) || 0) + 1);
            g.records.push(rec);
        }

        const list = [];
        for (const g of groups.values()) {
            g.records.sort((a, b) => a.timestamp - b.timestamp);
            const vehicles = Array.from(g.plateCounts.entries())
                .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
                .map(([plate, count]) => ({
                    plate,
                    count,
                    color: (colorMap && colorMap.get(plate)) || PLATE_PALETTE[0]
                }));

            const repCoord = pickRepresentativeCoord(g.records);
            list.push({
                placeKey: g.placeKey,
                name: g.name,
                hasOriginalRemark: g.hasOriginalRemark,
                lat: repCoord.lat,
                lng: repCoord.lng,
                count: g.count,
                vehicleCount: vehicles.length,
                days: g.daysSet.size,
                dayUnit,
                vehicles,
                records: g.records
            });
        }

        const mode = sortBy || 'vehicles';
        list.sort((a, b) => {
            if (mode === 'count') return b.count - a.count || b.vehicleCount - a.vehicleCount;
            if (mode === 'days') return b.days - a.days || b.vehicleCount - a.vehicleCount || b.count - a.count;
            return b.vehicleCount - a.vehicleCount || b.count - a.count || b.days - a.days;
        });

        return list;
    }

    function detectCooccurrences(records, config, colorMap) {
        const cfg = config || {};
        const maxMinutes = Math.max(1, Number(cfg.maxMinutes) || 10);
        const rawMeters = cfg.maxMeters;
        const maxMeters =
            rawMeters !== undefined && rawMeters !== null && rawMeters !== '' && Number.isFinite(Number(rawMeters))
                ? Math.max(0, Number(rawMeters))
                : 100;
        const minVehicles = Math.max(2, Number(cfg.minVehicles) || 2);
        const windowMs = maxMinutes * 60 * 1000;

        const sorted = records.slice().sort(compareRecordsStable);
        const rawEvents = [];

        for (let i = 0; i < sorted.length; i++) {
            const anchor = sorted[i];
            if (!hasKnownLocation(anchor)) continue;

            const cluster = [anchor];
            const plateSet = new Set([anchor.plate]);

            for (let j = i + 1; j < sorted.length; j++) {
                const cand = sorted[j];
                if (cand.timestamp - anchor.timestamp > windowMs) break;
                if (isSpatiallyMatched(anchor, cand, maxMeters)) {
                    cluster.push(cand);
                    plateSet.add(cand.plate);
                }
            }

            if (plateSet.size >= minVehicles) {
                rawEvents.push({
                    startTs: cluster[0].timestamp,
                    endTs: cluster[cluster.length - 1].timestamp,
                    placeKey: anchor.placeKey,
                    anchorRec: anchor,
                    cluster
                });
            }
        }

        const merged = [];
        for (const ev of rawEvents) {
            const existing = merged.find((m) => {
                // 僅合併時間實際重疊且符合使用者距離門檻之視窗，不以固定下限放寬門檻
                const timeOverlap = ev.startTs <= m.endTs && ev.endTs >= m.startTs;
                if (!timeOverlap) return false;
                return isSpatiallyMatched(m.anchorRec, ev.anchorRec, maxMeters);
            });

            if (existing) {
                for (const rec of ev.cluster) {
                    if (!existing.recordIds.has(rec.id)) {
                        existing.recordIds.add(rec.id);
                        existing.records.push(rec);
                    }
                }
                existing.startTs = Math.min(existing.startTs, ev.startTs);
                existing.endTs = Math.max(existing.endTs, ev.endTs);
            } else {
                const recIds = new Set(ev.cluster.map((r) => r.id));
                merged.push({
                    placeKey: ev.placeKey,
                    anchorRec: ev.anchorRec,
                    startTs: ev.startTs,
                    endTs: ev.endTs,
                    recordIds: recIds,
                    records: ev.cluster.slice()
                });
            }
        }

        const events = merged.map((m, idx) => {
            m.records.sort(compareRecordsStable);
            const byPlate = new Map();
            const placeFreq = new Map();

            for (const r of m.records) {
                if (!byPlate.has(r.plate)) byPlate.set(r.plate, []);
                byPlate.get(r.plate).push(r);
                placeFreq.set(r.placeName, (placeFreq.get(r.placeName) || 0) + 1);
            }

            const mainPlace = Array.from(placeFreq.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hant'))[0][0];
            const repCoord = pickRepresentativeCoord(m.records);
            const members = Array.from(byPlate.entries()).map(([plate, recs]) => ({
                plate,
                color: (colorMap && colorMap.get(plate)) || PLATE_PALETTE[0],
                count: recs.length,
                firstTime: recs[0].rocDateTime,
                shortTime: recs[0].timeStr,
                timestamp: recs[0].timestamp
            })).sort((a, b) => a.timestamp - b.timestamp || a.plate.localeCompare(b.plate));

            const spanSec = Math.round((m.endTs - m.startTs) / 1000);
            return {
                id: `CO-${idx + 1}`,
                placeKey: m.placeKey,
                placeName: mainPlace,
                lat: repCoord.lat,
                lng: repCoord.lng,
                startTs: m.startTs,
                endTs: m.endTs,
                startRocTime: m.records[0].rocDateTime,
                endTimeStr: m.records[m.records.length - 1].timeStr,
                spanSec,
                spanLabel: formatDuration(spanSec),
                maxMinutes,
                maxMeters,
                vehicleCount: members.length,
                plates: members.map((x) => x.plate),
                members,
                records: m.records
            };
        });

        events.sort((a, b) => b.vehicleCount - a.vehicleCount || a.spanSec - b.spanSec || b.startTs - a.startTs);
        return events;
    }

    /**
     * 找出兩台車在同事件中直接同時符合時間差與空間門檻的配對證據
     */
    function findDirectCooccurMatch(recsA, recsB, windowMs, maxMeters) {
        let earliest = null;
        for (const r1 of recsA) {
            for (const r2 of recsB) {
                if (Math.abs(r1.timestamp - r2.timestamp) > windowMs) continue;
                if (!isSpatiallyMatched(r1, r2, maxMeters)) continue;
                const earlierRec = r1.timestamp <= r2.timestamp ? r1 : r2;
                if (!earliest || earlierRec.timestamp < earliest.timestamp) {
                    earliest = earlierRec;
                }
            }
        }
        return earliest;
    }

    /**
     * 伴隨車輛（重複共現車組）彙總排行：
     * 逐對查核是否至少存在一組同時符合時間窗與距離門檻的直接紀錄，避免傳遞串鏈誤列未同行車組
     */
    function summarizeCooccurPairs(events, colorMap, filterOpts, coConfig) {
        const pairMap = new Map();
        const overnight = isOvernightFilter(filterOpts);
        const dayUnit = overnight ? '晚' : '天';

        for (const ev of events || []) {
            const evMinutes = ev.maxMinutes !== undefined ? ev.maxMinutes : ((coConfig && coConfig.maxMinutes) || 10);
            const evMeters = ev.maxMeters !== undefined ? ev.maxMeters : ((coConfig && coConfig.maxMeters !== undefined) ? coConfig.maxMeters : 100);
            const windowMs = Math.max(1, Number(evMinutes) || 10) * 60 * 1000;
            const maxMeters = Math.max(0, Number(evMeters) || 0);

            const byPlate = new Map();
            for (const rec of ev.records || []) {
                if (!byPlate.has(rec.plate)) byPlate.set(rec.plate, []);
                byPlate.get(rec.plate).push(rec);
            }
            const sortedPlates = Array.from(byPlate.keys()).sort();

            for (let i = 0; i < sortedPlates.length; i++) {
                for (let j = i + 1; j < sortedPlates.length; j++) {
                    const p1 = sortedPlates[i];
                    const p2 = sortedPlates[j];
                    const matchedRec = findDirectCooccurMatch(byPlate.get(p1), byPlate.get(p2), windowMs, maxMeters);
                    if (!matchedRec) continue;

                    const dayKey = filterOpts ? getRecordDayBucket(matchedRec, filterOpts).key : matchedRec.isoDate;
                    const key = `${p1}|${p2}`;
                    let entry = pairMap.get(key);
                    if (!entry) {
                        entry = {
                            key,
                            plates: [p1, p2],
                            colors: [
                                (colorMap && colorMap.get(p1)) || PLATE_PALETTE[0],
                                (colorMap && colorMap.get(p2)) || PLATE_PALETTE[1]
                            ],
                            eventCount: 0,
                            placesSet: new Set(),
                            daysSet: new Set(),
                            events: []
                        };
                        pairMap.set(key, entry);
                    }
                    entry.eventCount++;
                    entry.placesSet.add(ev.placeName);
                    entry.daysSet.add(dayKey);
                    entry.events.push(ev);
                }
            }
        }

        return Array.from(pairMap.values())
            .map((e) => ({
                key: e.key,
                plates: e.plates,
                colors: e.colors,
                eventCount: e.eventCount,
                placeCount: e.placesSet.size,
                dayCount: e.daysSet.size,
                dayUnit,
                places: Array.from(e.placesSet),
                events: e.events
            }))
            .sort((a, b) => b.eventCount - a.eventCount || b.placeCount - a.placeCount || b.dayCount - a.dayCount || a.key.localeCompare(b.key));
    }

    function formatDuration(sec) {
        if (sec < 60) return `${sec} 秒內`;
        const m = Math.floor(sec / 60);
        const s = sec % 60;
        return s > 0 ? `${m} 分 ${s} 秒內` : `${m} 分鐘內`;
    }

    const api = {
        PLATE_PALETTE,
        normalizePlateToken,
        parseKeywordQuery,
        matchesKeywordQuery,
        parseHHMM,
        assignPlateColors,
        isMinuteInWindow,
        isHourInWindow,
        isOvernightFilter,
        getRecordDayBucket,
        summarizeDayBuckets,
        mergeUniqueRecords,
        deduplicateRecords,
        filterRecords,
        computeHourlyDistribution,
        summarizeByVehicle,
        summarizeHotspots,
        detectCooccurrences,
        summarizeCooccurPairs,
        isSpatiallyMatched,
        getRecordContentFingerprint,
        haversineMeters,
        formatDuration
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    } else {
        root.LPRAnalyzer = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
