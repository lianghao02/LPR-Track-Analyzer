/* 車行軌跡手帳 — 報表解析模組 (支援 .xlsx / .xls / .csv 與民國年時間) */
(function (root) {
    'use strict';

    const HEADER_ALIASES = {
        index: ['編號', '序號', '項次', 'no', 'id'],
        plate: ['車號', '車牌', '車牌號碼', '牌照', '牌照號碼', 'plate'],
        time: ['時間', '經過時間', '辨識時間', '日期時間', '紀錄時間', 'datetime', 'time'],
        source: ['來源', '縣市', '單位', '機關', 'source'],
        remark: ['備註', '處所', '地點', '路口', '監視器', '監視器地點', '位置', '鏡頭名稱', 'remark', 'location'],
        coord: ['經緯度', '座標', 'gps', 'coord', 'coordinates'],
        lat: ['緯度', 'lat', 'latitude'],
        lng: ['經度', 'lng', 'lon', 'longitude']
    };

    function pad2(n) {
        return String(n).padStart(2, '0');
    }

    /**
     * 正規化車號：全形轉半形、轉大寫並移除空白與各類連字號／底線
     * 讓 AAA-1111、AAA111-1、AAA1111 等異體寫法統一歸併為同一台車
     */
    function normalizePlate(raw) {
        const text = String(raw ?? '')
            .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
            .replace(/\u3000/g, ' ')
            .trim()
            .toUpperCase();
        if (!text) return '';
        const cleaned = text.replace(/[\s\-‐‑‒–—―−_]+/g, '');
        return cleaned || text;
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

    function buildParsedTime(year, month, day, hour, minute, second) {
        if (month < 1 || month > 12 || day < 1 || day > 31) return null;
        if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;

        const adYear = year <= 250 ? year + 1911 : year;
        const rocYear = adYear - 1911;
        const dt = new Date(adYear, month - 1, day, hour, minute, second);
        if (
            Number.isNaN(dt.getTime()) ||
            dt.getFullYear() !== adYear ||
            dt.getMonth() !== month - 1 ||
            dt.getDate() !== day ||
            dt.getHours() !== hour ||
            dt.getMinutes() !== minute ||
            dt.getSeconds() !== second
        ) {
            return null;
        }

        const isoDate = `${adYear}-${pad2(month)}-${pad2(day)}`;
        const rocDate = `${rocYear}/${pad2(month)}/${pad2(day)}`;
        const timeStr = `${pad2(hour)}:${pad2(minute)}:${pad2(second)}`;
        return {
            timestamp: dt.getTime(),
            adYear,
            rocYear,
            month,
            day,
            hour,
            minute,
            second,
            minuteOfDay: hour * 60 + minute + second / 60,
            isoDate,
            rocDate,
            timeStr,
            rocDateTime: `${rocDate} ${timeStr}`
        };
    }

    /**
     * 解析民國年 / 西元年文字或 Excel 日期序號
     * 例如：115/12/01 11:04:28、2026-12-01 11:04:28
     */
    function parseDateTime(raw) {
        if (raw === null || raw === undefined || raw === '') return null;

        // Excel 數值型日期序號（1900 基準）
        if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000 && raw < 80000) {
            const utcMs = Math.round((raw - 25569) * 86400 * 1000);
            const d = new Date(utcMs);
            return buildParsedTime(
                d.getUTCFullYear(),
                d.getUTCMonth() + 1,
                d.getUTCDate(),
                d.getUTCHours(),
                d.getUTCMinutes(),
                d.getUTCSeconds()
            );
        }

        if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
            return buildParsedTime(
                raw.getFullYear(),
                raw.getMonth() + 1,
                raw.getDate(),
                raw.getHours(),
                raw.getMinutes(),
                raw.getSeconds()
            );
        }

        const str = String(raw).trim().replace(/T/, ' ').replace(/年|月/g, '/').replace(/日/g, '');
        const match = str.match(/^(\d{2,4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/);
        if (!match) return null;

        return buildParsedTime(
            parseInt(match[1], 10),
            parseInt(match[2], 10),
            parseInt(match[3], 10),
            parseInt(match[4], 10),
            parseInt(match[5], 10),
            match[6] !== undefined ? parseInt(match[6], 10) : 0
        );
    }

    /**
     * 解析經緯度字串，如 "(22.990076,120.17882)" 或獨立 lat/lng 欄位
     */
    function parseCoords(coordRaw, latRaw, lngRaw) {
        let lat = NaN;
        let lng = NaN;

        if (latRaw !== undefined && lngRaw !== undefined && latRaw !== '' && lngRaw !== '') {
            lat = parseFloat(String(latRaw).trim());
            lng = parseFloat(String(lngRaw).trim());
        } else if (coordRaw !== undefined && coordRaw !== null && String(coordRaw).trim() !== '') {
            const nums = String(coordRaw).match(/-?\d+(?:\.\d+)?/g);
            if (nums && nums.length >= 2) {
                lat = parseFloat(nums[0]);
                lng = parseFloat(nums[1]);
            }
        }

        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

        // 若經緯度順序寫反（台灣經度約 118~123、緯度約 21~26），自動交換
        if (lat > 90 && Math.abs(lng) <= 90) {
            const tmp = lat;
            lat = lng;
            lng = tmp;
        }
        if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
        if (lat === 0 && lng === 0) return null;

        return { lat, lng };
    }

    function normalizeHeader(cell) {
        return String(cell || '').trim().toLowerCase().replace(/\s+/g, '');
    }

    function escapeRegExp(str) {
        return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function matchesHeaderAlias(normalizedCol, rawLowerCol, alias, allowSubstring) {
        if (normalizedCol === alias) return true;
        if (!allowSubstring) return false;
        // 純英數短別名（如 lat/lng/lon/no/id）僅接受詞邊界比對，避免 plate 誤命中 lat
        if (/^[a-z0-9]{1,3}$/.test(alias)) {
            const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(alias)}(?:[^a-z0-9]|$)`);
            return re.test(rawLowerCol);
        }
        return normalizedCol.includes(alias);
    }

    function detectColumns(headerRow) {
        const map = { index: -1, plate: -1, time: -1, source: -1, remark: -1, coord: -1, lat: -1, lng: -1 };
        const normalized = headerRow.map(normalizeHeader);
        const rawLower = headerRow.map((cell) => String(cell || '').trim().toLowerCase());
        const usedCols = new Set();
        const keys = Object.keys(HEADER_ALIASES);

        // 第一階段：精確名稱比對優先，避免短別名搶佔其他欄位
        keys.forEach((key) => {
            const aliases = HEADER_ALIASES[key];
            for (let i = 0; i < normalized.length; i++) {
                if (usedCols.has(i)) continue;
                const col = normalized[i];
                if (!col) continue;
                if (aliases.some((alias) => matchesHeaderAlias(col, rawLower[i], alias, false))) {
                    map[key] = i;
                    usedCols.add(i);
                    break;
                }
            }
        });

        // 第二階段：僅針對尚未匹配之欄位執行受控子字串／詞邊界比對
        keys.forEach((key) => {
            if (map[key] !== -1) return;
            const aliases = HEADER_ALIASES[key];
            for (let i = 0; i < normalized.length; i++) {
                if (usedCols.has(i)) continue;
                const col = normalized[i];
                if (!col) continue;
                if (aliases.some((alias) => matchesHeaderAlias(col, rawLower[i], alias, true))) {
                    map[key] = i;
                    usedCols.add(i);
                    break;
                }
            }
        });

        // 若無明確表頭，退回標準 6 欄格式（編號, 車號, 時間, 來源, 備註, 經緯度）
        const hasHeader = map.plate !== -1 && map.time !== -1;
        if (!hasHeader) {
            return {
                hasHeader: false,
                map: { index: 0, plate: 1, time: 2, source: 3, remark: 4, coord: 5, lat: -1, lng: -1 }
            };
        }
        return { hasHeader: true, map };
    }

    function parseCsvText(text) {
        const rows = [];
        let row = [];
        let field = '';
        let inQuotes = false;

        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (inQuotes) {
                if (ch === '"') {
                    if (text[i + 1] === '"') {
                        field += '"';
                        i++;
                    } else {
                        inQuotes = false;
                    }
                } else {
                    field += ch;
                }
            } else if (ch === '"') {
                inQuotes = true;
            } else if (ch === ',') {
                row.push(field);
                field = '';
            } else if (ch === '\r') {
                if (text[i + 1] === '\n') i++;
                row.push(field);
                rows.push(row);
                row = [];
                field = '';
            } else if (ch === '\n') {
                row.push(field);
                rows.push(row);
                row = [];
                field = '';
            } else {
                field += ch;
            }
        }
        if (field.length > 0 || row.length > 0) {
            row.push(field);
            rows.push(row);
        }
        return rows;
    }

    /**
     * 將二維陣列轉成正規化車行紀錄
     */
    function parseRows(rows, fileName, sheetName) {
        if (!Array.isArray(rows) || rows.length === 0) {
            return { records: [], skipped: 0 };
        }

        // 略過前方完全空白列
        let startIdx = 0;
        while (startIdx < rows.length && rows[startIdx].every((c) => String(c || '').trim() === '')) {
            startIdx++;
        }
        if (startIdx >= rows.length) return { records: [], skipped: 0 };

        const { hasHeader, map } = detectColumns(rows[startIdx]);
        const dataStart = hasHeader ? startIdx + 1 : startIdx;
        const cleanFileName = String(fileName || '');
        const cleanSheetName = String(sheetName || '');
        const idPrefix = cleanSheetName ? `${cleanFileName || 'file'}:${cleanSheetName}` : (cleanFileName || 'file');

        const records = [];
        let skipped = 0;

        for (let r = dataStart; r < rows.length; r++) {
            const row = rows[r];
            if (!row || row.every((c) => String(c || '').trim() === '')) continue;

            // 保留原始車號字串供比對與追溯，另存正規化車號供歸併與搜尋
            const rawPlate = String(row[map.plate] ?? '').trim();
            const plate = normalizePlate(rawPlate);
            const parsedTime = parseDateTime(row[map.time]);
            if (!plate || !parsedTime) {
                skipped++;
                continue;
            }

            const rawRemark = map.remark >= 0 ? String(row[map.remark] ?? '').trim() : '';
            const source = map.source >= 0 ? String(row[map.source] ?? '').trim() : '';
            const coordRaw = map.coord >= 0 ? row[map.coord] : '';
            const latRaw = map.lat >= 0 ? row[map.lat] : undefined;
            const lngRaw = map.lng >= 0 ? row[map.lng] : undefined;
            const coords = parseCoords(coordRaw, latRaw, lngRaw);
            const sourceRow = r + 1;

            records.push({
                id: `${idPrefix}#${sourceRow}`,
                seq: map.index >= 0 ? String(row[map.index] ?? '').trim() : String(sourceRow),
                plate,
                rawPlate,
                timestamp: parsedTime.timestamp,
                adYear: parsedTime.adYear,
                rocYear: parsedTime.rocYear,
                hour: parsedTime.hour,
                minute: parsedTime.minute,
                second: parsedTime.second,
                minuteOfDay: parsedTime.minuteOfDay,
                isoDate: parsedTime.isoDate,
                rocDate: parsedTime.rocDate,
                timeStr: parsedTime.timeStr,
                rocDateTime: parsedTime.rocDateTime,
                source,
                rawRemark,
                hasOriginalRemark: rawRemark.length > 0,
                placeName: rawRemark || '未標記處所',
                placeKey: '',
                lat: coords ? coords.lat : null,
                lng: coords ? coords.lng : null,
                fileName: cleanFileName,
                sheetName: cleanSheetName,
                sourceRow
            });
        }

        return { records, skipped };
    }

    const SAME_REMARK_CLUSTER_METERS = 100;

    function pickRepresentativeCoord(points) {
        if (!points || points.length === 0) return null;
        if (points.length === 1) return { lat: points[0].lat, lng: points[0].lng };
        let latSum = 0;
        let lngSum = 0;
        for (const p of points) {
            latSum += p.lat;
            lngSum += p.lng;
        }
        const cLat = latSum / points.length;
        const cLng = lngSum / points.length;
        let best = points[0];
        let bestDist = Infinity;
        for (const p of points) {
            const d = haversineMeters(p.lat, p.lng, cLat, cLng);
            if (d < bestDist || (d === bestDist && (p.lat < best.lat || (p.lat === best.lat && p.lng < best.lng)))) {
                bestDist = d;
                best = p;
            }
        }
        return { lat: best.lat, lng: best.lng };
    }

    /**
     * 為所有紀錄建立穩定的處所群組鍵：
     * - 同名備註但座標相距超過 100 公尺時依空間拆群，避免同名遠點誤合併並算出未出現的中間座標
     * - 無備註有座標點保留 35 公尺補名顯示，但維持獨立座標鍵（補名不代表同點）
     * - 無備註且無座標點標記為 U:unknown（不作為同點去重或共現依據）
     */
    function enrichMissingRemarks(records) {
        const knownPoints = [];
        const seenKnown = new Set();
        const namedGroups = new Map();

        for (const rec of records) {
            if (rec.hasOriginalRemark) {
                if (!namedGroups.has(rec.rawRemark)) namedGroups.set(rec.rawRemark, []);
                namedGroups.get(rec.rawRemark).push(rec);

                if (rec.lat !== null && rec.lng !== null) {
                    const key = `${rec.rawRemark}|${rec.lat.toFixed(6)},${rec.lng.toFixed(6)}`;
                    if (!seenKnown.has(key)) {
                        seenKnown.add(key);
                        knownPoints.push({ name: rec.rawRemark, lat: rec.lat, lng: rec.lng });
                    }
                }
            }
        }

        // 先處理具名處所，對同名但座標相距超過 100m 的遠點依空間分群（完整連結，防止鏈式漂移）
        for (const [remark, recs] of namedGroups.entries()) {
            const withCoord = recs
                .filter((r) => r.lat !== null && r.lng !== null)
                .sort((a, b) => a.lat - b.lat || a.lng - b.lng);
            const withoutCoord = recs.filter((r) => r.lat === null || r.lng === null);

            if (withCoord.length === 0) {
                for (const r of withoutCoord) {
                    r.placeName = remark;
                    r.placeKey = `N:${remark}`;
                }
                continue;
            }

            const clusters = [];
            for (const r of withCoord) {
                let targetCluster = null;
                let bestMinDist = Infinity;
                for (const cl of clusters) {
                    let allWithin = true;
                    let nearestInCl = Infinity;
                    for (const pt of cl.uniquePts) {
                        const d = haversineMeters(r.lat, r.lng, pt.lat, pt.lng);
                        if (d > SAME_REMARK_CLUSTER_METERS) {
                            allWithin = false;
                            break;
                        }
                        if (d < nearestInCl) nearestInCl = d;
                    }
                    if (allWithin && nearestInCl < bestMinDist) {
                        bestMinDist = nearestInCl;
                        targetCluster = cl;
                    }
                }
                if (targetCluster) {
                    targetCluster.records.push(r);
                    const ptKey = `${r.lat.toFixed(6)},${r.lng.toFixed(6)}`;
                    if (!targetCluster.seenPts.has(ptKey)) {
                        targetCluster.seenPts.add(ptKey);
                        targetCluster.uniquePts.push({ lat: r.lat, lng: r.lng });
                    }
                } else {
                    const ptKey = `${r.lat.toFixed(6)},${r.lng.toFixed(6)}`;
                    clusters.push({
                        records: [r],
                        seenPts: new Set([ptKey]),
                        uniquePts: [{ lat: r.lat, lng: r.lng }]
                    });
                }
            }

            if (clusters.length === 1) {
                for (const r of recs) {
                    r.placeName = remark;
                    r.placeKey = `N:${remark}`;
                }
            } else {
                for (const cl of clusters) {
                    const rep = pickRepresentativeCoord(cl.records);
                    const coordTag = `${rep.lat.toFixed(4)}, ${rep.lng.toFixed(4)}`;
                    const coordKey = `${rep.lat.toFixed(4)},${rep.lng.toFixed(4)}`;
                    for (const r of cl.records) {
                        r.placeName = `${remark} (${coordTag})`;
                        r.placeKey = `N:${remark}@${coordKey}`;
                    }
                }
                for (const r of withoutCoord) {
                    r.placeName = `${remark}（無座標）`;
                    r.placeKey = `N:${remark}@nocoord`;
                }
            }
        }

        // 處理無原始備註之紀錄
        for (const rec of records) {
            if (rec.hasOriginalRemark) continue;
            if (rec.lat !== null && rec.lng !== null) {
                const latKey = rec.lat.toFixed(4);
                const lngKey = rec.lng.toFixed(4);
                // 若 35 公尺內有已知處所則保留補名提示，但維持獨立座標鍵（補名不代表同點）
                let nearest = null;
                let minDist = 35;
                for (const kp of knownPoints) {
                    if (Math.abs(kp.lat - rec.lat) > 0.0005 || Math.abs(kp.lng - rec.lng) > 0.0005) continue;
                    const d = haversineMeters(rec.lat, rec.lng, kp.lat, kp.lng);
                    if (d <= minDist) {
                        minDist = d;
                        nearest = kp;
                    }
                }
                if (nearest) {
                    rec.placeName = `${nearest.name}（鄰近處所參考名稱）`;
                    rec.placeKey = `C:${latKey},${lngKey}`;
                } else {
                    rec.placeName = `未標記處所 (${latKey}, ${lngKey})`;
                    rec.placeKey = `C:${latKey},${lngKey}`;
                }
            } else {
                rec.placeName = '未標記處所（無座標）';
                rec.placeKey = 'U:unknown';
            }
        }
        return records;
    }

    function decodeCsvBuffer(arrayBuffer) {
        const bytes = new Uint8Array(arrayBuffer);
        // 檢查 UTF-8 BOM
        if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
            return new TextDecoder('utf-8').decode(bytes.subarray(3));
        }
        // 優先嘗試嚴格 UTF-8，失敗時自動降級為 Big5（台灣警政／公務系統常見編碼）
        try {
            return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch (_err) {
            try {
                return new TextDecoder('big5').decode(bytes);
            } catch (_err2) {
                return new TextDecoder('utf-8').decode(bytes);
            }
        }
    }

    /**
     * 解析瀏覽器 File 物件（支援 .xlsx / .xls / .csv）
     */
    async function parseFile(file, xlsxLib) {
        const XLSX = xlsxLib || (typeof window !== 'undefined' ? window.XLSX : null);
        const name = file.name || '未命名報表';
        const lower = name.toLowerCase();
        const buffer = await file.arrayBuffer();

        if (lower.endsWith('.csv')) {
            const text = decodeCsvBuffer(buffer);
            const rows = parseCsvText(text);
            return parseRows(rows, name, '');
        }

        if (!XLSX) {
            throw new Error('找不到本機 Excel 解析模組 (XLSX)，請確認 vendor/xlsx/xlsx.bundle.js 存在。');
        }

        const wb = XLSX.read(new Uint8Array(buffer), { type: 'array' });
        const allRecords = [];
        let totalSkipped = 0;

        for (const sheetName of wb.SheetNames) {
            const ws = wb.Sheets[sheetName];
            if (!ws) continue;
            const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
            const res = parseRows(rows, name, sheetName);
            allRecords.push(...res.records);
            totalSkipped += res.skipped;
        }
        return { records: allRecords, skipped: totalSkipped };
    }

    const api = {
        normalizePlate,
        parseDateTime,
        parseCoords,
        parseCsvText,
        parseRows,
        enrichMissingRemarks,
        parseFile,
        haversineMeters
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    } else {
        root.LPRParser = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
