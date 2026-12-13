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

    /**
     * 去除完全相同的重複紀錄（追加匯入同一報表時防膨脹）
     */
    function mergeUniqueRecords(existingRecords, newRecords) {
        const seen = new Set();
        const result = [];
        let duplicatesSkipped = 0;

        for (const r of existingRecords) {
            const fp = `${r.plate}|${r.timestamp}|${r.rawRemark}|${r.lat ?? ''},${r.lng ?? ''}`;
            seen.add(fp);
            result.push(r);
        }
        for (const r of newRecords) {
            const fp = `${r.plate}|${r.timestamp}|${r.rawRemark}|${r.lat ?? ''},${r.lng ?? ''}`;
            if (seen.has(fp)) {
                duplicatesSkipped++;
            } else {
                seen.add(fp);
                result.push(r);
            }
        }
        result.sort((a, b) => a.timestamp - b.timestamp);
        return { records: result, added: newRecords.length - duplicatesSkipped, duplicatesSkipped };
    }

    function deduplicateRecords(records, dedupSeconds) {
        if (!dedupSeconds || dedupSeconds <= 0 || records.length <= 1) {
            return { records: records.slice(), removed: 0 };
        }
        const sorted = records.slice().sort((a, b) => a.timestamp - b.timestamp);
        const lastByPlate = new Map();
        const kept = [];
        let removed = 0;
        const thresholdMs = dedupSeconds * 1000;

        for (const rec of sorted) {
            const prevList = lastByPlate.get(rec.plate);
            let isDup = false;
            if (prevList) {
                for (let i = prevList.length - 1; i >= 0; i--) {
                    const prev = prevList[i];
                    if (rec.timestamp - prev.timestamp > thresholdMs) break;
                    const samePlace = rec.placeKey === prev.placeKey;
                    const nearCoord =
                        !samePlace &&
                        rec.lat !== null && prev.lat !== null &&
                        Math.abs(rec.lat - prev.lat) < 0.0006 &&
                        Math.abs(rec.lng - prev.lng) < 0.0006 &&
                        haversineMeters(rec.lat, rec.lng, prev.lat, prev.lng) <= 40;
                    if (samePlace || nearCoord) {
                        isDup = true;
                        break;
                    }
                }
            }
            if (isDup) {
                removed++;
            } else {
                kept.push(rec);
                if (!lastByPlate.has(rec.plate)) lastByPlate.set(rec.plate, []);
                lastByPlate.get(rec.plate).push(rec);
            }
        }
        return { records: kept, removed };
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
        return deduplicateRecords(matched, dedupSec);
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

            list.push({
                placeKey: g.placeKey,
                name: g.name,
                hasOriginalRemark: g.hasOriginalRemark,
                lat: g.coordCnt > 0 ? g.latSum / g.coordCnt : null,
                lng: g.coordCnt > 0 ? g.lngSum / g.coordCnt : null,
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
        const maxMeters = Math.max(0, Number(cfg.maxMeters) ?? 100);
        const minVehicles = Math.max(2, Number(cfg.minVehicles) || 2);
        const windowMs = maxMinutes * 60 * 1000;

        const sorted = records.slice().sort((a, b) => a.timestamp - b.timestamp);
        const rawEvents = [];

        for (let i = 0; i < sorted.length; i++) {
            const anchor = sorted[i];
            const cluster = [anchor];
            const plateSet = new Set([anchor.plate]);

            for (let j = i + 1; j < sorted.length; j++) {
                const cand = sorted[j];
                if (cand.timestamp - anchor.timestamp > windowMs) break;

                let spatialMatch = anchor.placeKey === cand.placeKey;
                if (!spatialMatch && maxMeters > 0 && anchor.lat !== null && cand.lat !== null) {
                    const degPad = maxMeters / 90000 + 0.001;
                    if (Math.abs(anchor.lat - cand.lat) <= degPad && Math.abs(anchor.lng - cand.lng) <= degPad) {
                        spatialMatch = haversineMeters(anchor.lat, anchor.lng, cand.lat, cand.lng) <= maxMeters;
                    }
                }

                if (spatialMatch) {
                    cluster.push(cand);
                    plateSet.add(cand.plate);
                }
            }

            if (plateSet.size >= minVehicles) {
                rawEvents.push({
                    startTs: cluster[0].timestamp,
                    endTs: cluster[cluster.length - 1].timestamp,
                    placeKey: anchor.placeKey,
                    cluster
                });
            }
        }

        const merged = [];
        for (const ev of rawEvents) {
            const existing = merged.find((m) => {
                const timeOverlap = ev.startTs <= m.endTs + windowMs * 0.5 && ev.endTs >= m.startTs - windowMs * 0.5;
                if (!timeOverlap) return false;
                return (
                    m.placeKey === ev.placeKey ||
                    (m.lat !== null && ev.cluster[0].lat !== null &&
                        haversineMeters(m.lat, m.lng, ev.cluster[0].lat, ev.cluster[0].lng) <= Math.max(maxMeters, 60))
                );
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
                const firstWithCoord = ev.cluster.find((r) => r.lat !== null && r.lng !== null);
                merged.push({
                    placeKey: ev.placeKey,
                    startTs: ev.startTs,
                    endTs: ev.endTs,
                    lat: firstWithCoord ? firstWithCoord.lat : null,
                    lng: firstWithCoord ? firstWithCoord.lng : null,
                    recordIds: recIds,
                    records: ev.cluster.slice()
                });
            }
        }

        const events = merged.map((m, idx) => {
            m.records.sort((a, b) => a.timestamp - b.timestamp);
            const byPlate = new Map();
            let latSum = 0, lngSum = 0, coordCnt = 0;
            const placeFreq = new Map();

            for (const r of m.records) {
                if (!byPlate.has(r.plate)) byPlate.set(r.plate, []);
                byPlate.get(r.plate).push(r);
                if (r.lat !== null && r.lng !== null) {
                    latSum += r.lat;
                    lngSum += r.lng;
                    coordCnt++;
                }
                placeFreq.set(r.placeName, (placeFreq.get(r.placeName) || 0) + 1);
            }

            const mainPlace = Array.from(placeFreq.entries()).sort((a, b) => b[1] - a[1])[0][0];
            const members = Array.from(byPlate.entries()).map(([plate, recs]) => ({
                plate,
                color: (colorMap && colorMap.get(plate)) || PLATE_PALETTE[0],
                count: recs.length,
                firstTime: recs[0].rocDateTime,
                shortTime: recs[0].timeStr,
                timestamp: recs[0].timestamp
            })).sort((a, b) => a.timestamp - b.timestamp);

            const spanSec = Math.round((m.endTs - m.startTs) / 1000);
            return {
                id: `CO-${idx + 1}`,
                placeKey: m.placeKey,
                placeName: mainPlace,
                lat: coordCnt > 0 ? latSum / coordCnt : null,
                lng: coordCnt > 0 ? lngSum / coordCnt : null,
                startTs: m.startTs,
                endTs: m.endTs,
                startRocTime: m.records[0].rocDateTime,
                endTimeStr: m.records[m.records.length - 1].timeStr,
                spanSec,
                spanLabel: formatDuration(spanSec),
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
     * 伴隨車輛（重複共現車組）彙總排行：
     * 找出在多個時間或多個不同處所重複同時出現的車牌配對，過濾掉單次巧合路過
     */
    function summarizeCooccurPairs(events, colorMap, filterOpts) {
        const pairMap = new Map();
        const overnight = isOvernightFilter(filterOpts);
        const dayUnit = overnight ? '晚' : '天';

        for (const ev of events || []) {
            const sortedPlates = ev.plates.slice().sort();
            const firstRec = ev.records[0];
            const dayKey = firstRec && filterOpts ? getRecordDayBucket(firstRec, filterOpts).key : (firstRec ? firstRec.isoDate : ev.startRocTime.slice(0, 9));

            for (let i = 0; i < sortedPlates.length; i++) {
                for (let j = i + 1; j < sortedPlates.length; j++) {
                    const p1 = sortedPlates[i];
                    const p2 = sortedPlates[j];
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
            .sort((a, b) => b.eventCount - a.eventCount || b.placeCount - a.placeCount || b.dayCount - a.dayCount);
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
        haversineMeters,
        formatDuration
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    } else {
        root.LPRAnalyzer = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
