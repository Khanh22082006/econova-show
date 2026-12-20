/**
 * ECONOVA SHOW — UNIFIED FLEXIBLE QUESTION BANK PARSER ENGINE
 * Supports .xlsx, .xls, .csv, .tsv, .json with automatic multi-layout detection:
 *   1. Multi-Sheet by point level (10đ / 20đ / 40đ or Dễ / Trung bình / Khó or Easy / Medium / Hard)
 *   2. Horizontal Multi-Group tables (classic Econova 3-group or any column count / offset)
 *   3. Vertical Stacked Sections in a single sheet (GÓI 10 ĐIỂM -> rows -> GÓI 20 ĐIỂM -> ...)
 *   4. Flat Single Table with Points/Difficulty column in ANY column order (supports merged cells)
 *   5. Smart Multiple-Choice (A/B/C/D) & Separate Explanation column merging
 *   6. Headerless smart heuristic fallback
 *
 * Works in both Browser (window.EconovaExcelParser) and Node.js (module.exports).
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.EconovaExcelParser = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const VALID_POINTS = [10, 20, 40];

    function normText(val) {
        if (val === null || val === undefined) return '';
        return String(val)
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[đĐ]/g, 'd')
            .toLowerCase()
            .replace(/[\r\n\t]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function cleanCell(val) {
        if (val === null || val === undefined) return '';
        return String(val).replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    }

    function isGuideSheetName(name) {
        const n = normText(name).replace(/[_\-]+/g, ' ');
        if (!n) return false;
        return /\b(huong dan|guide|readme|instruction|info|thong tin|cover|bia|gioi thieu|luu y|note|ghi chu|summary|tong hop|mau huong dan)\b/.test(n);
    }

    function isTieBreakSheetName(name) {
        const n = normText(name).replace(/[_\-]+/g, ' ');
        if (!n) return false;
        return /\b(cau hoi phu|cau phu|tie break|tiebreak|sudden death|chp|phu)\b/.test(n);
    }

    function detectPointBucket(val, opts) {
        const options = opts || {};
        const n = normText(val);
        if (!n) return null;

        // Ignore obvious non-point text unless it's explicitly a point/difficulty phrase
        if (n.length > 80 && !options.allowLong) return null;

        // Direct numeric exact match
        const pureNum = n.replace(/[^\d]/g, '');
        if (/^(10|20|40)$/.test(n)) return parseInt(n, 10);
        if (/^(10|20|40)\s*(d|diem|pt|pts|point|points|score)?$/.test(n)) {
            return parseInt(pureNum, 10);
        }

        // Explicit point mentions like "goi 10 diem", "muc 20d", "40 points", "cau hoi 40 diem"
        const explicitPt = n.match(/(?:^|[^0-9])(10|20|40)\s*(?:diem|d\b|pt|pts|point|points)/);
        if (explicitPt) return parseInt(explicitPt[1], 10);

        const prefixPt = n.match(/(?:goi|muc|phan|nhom|bang|pack|package|tier|level|cau hoi)\s*(?:so\s*)?(10|20|40)(?:$|[^0-9])/);
        if (prefixPt) return parseInt(prefixPt[1], 10);

        // Standalone 10/20/40 in sheet names or short labels (e.g. "10_Diem", "De 20", "Goi_40")
        if (options.isSheetName || options.isPointsCol || options.isBanner) {
            const tokenPt = n.match(/(?:^|[\s_\-:/(])(10|20|40)(?:$|[\s_\-:/)])/);
            if (tokenPt) return parseInt(tokenPt[1], 10);
        }

        // Difficulty keywords (Vietnamese + English)
        if (/(?:^|[\s_\-:/(])(de|easy|basic|co ban|coban|nhe|lv\s*1|level\s*1|muc\s*1|cap\s*1|tier\s*1)(?:$|[\s_\-:/)])/.test(n)) {
            // Guard against Vietnamese word "de" inside "de thi" / "bo de" / "de 1"
            if (!/\b(de thi|bo de|de mau|de so|de\s+\d+|chuyen de|chu de|van de|de xuat)\b/.test(n)) {
                return 10;
            }
        }
        if (/(?:^|[\s_\-:/(])(trung binh|trungbinh|tb|medium|normal|vua|kha|intermediate|lv\s*2|level\s*2|muc\s*2|cap\s*2|tier\s*2)(?:$|[\s_\-:/)])/.test(n)) {
            return 20;
        }
        if (/(?:^|[\s_\-:/(])(kho|hard|difficult|advanced|nang cao|nangcao|chuyen sau|lv\s*3|level\s*3|muc\s*3|cap\s*3|tier\s*3)(?:$|[\s_\-:/)])/.test(n)) {
            return 40;
        }

        // Numeric level 1/2/3 ONLY when explicitly inside a Points/Level column
        if (options.isPointsCol) {
            if (n === '1') return 10;
            if (n === '2') return 20;
            if (n === '3' || n === '30' || /^30\s*(d|diem|pt|pts|point|points)$/.test(n)) return 40;
        }

        return null;
    }

    function classifyHeaderCell(val) {
        const n = normText(val);
        if (!n || n.length > 48) return null;
        // Ignore sentences ending with '?' or '.' that look like actual question text
        if (n.endsWith('?') || n.split(' ').length > 7) return null;

        // Multiple choice options A/B/C/D
        if (/^(?:a|dap an a|lua chon a|phuong an a|option a|choice a|pa a)$/.test(n)) return 'optA';
        if (/^(?:b|dap an b|lua chon b|phuong an b|option b|choice b|pa b)$/.test(n)) return 'optB';
        if (/^(?:c|dap an c|lua chon c|phuong an c|option c|choice c|pa c)$/.test(n)) return 'optC';
        if (/^(?:d|dap an d|lua chon d|phuong an d|option d|choice d|pa d)$/.test(n)) return 'optD';

        // STT / Index
        if (/^(?:stt|s\.t\.t|no\.?|#|so tt|thu tu|index|id|ma cau|cau so|so thu tu|tt)$/.test(n)) return 'stt';

        // Video / Media / Link
        if (/(?:video|media|clip|mp4|link|duong dan|tep|file|url|audio|am thanh|hinh anh|image|anh)/.test(n)) {
            if (!/(?:cau hoi|question|dap an|answer)/.test(n)) return 'vid';
        }

        // Answer (including "Đáp án & Giải thích")
        if (/(?:dap an|tra loi|answer|key|solution|ket qua|correct|loi giai)/.test(n)) {
            return 'a';
        }

        // Separate Explanation column
        if (/(?:giai thich|explanation|chi tiet|rationale|ly giai|ghi chu|note|hint|goi y)/.test(n)) {
            return 'exp';
        }

        // Question
        if (/(?:cau hoi|noi dung|question|prompt|de bai|content|statement|quiz|problem|cau dan)/.test(n)) {
            return 'q';
        }

        // Points / Difficulty / Package
        if (/(?:diem|muc diem|goi diem|goi|do kho|muc do|cap do|point|pts|score|level|difficulty|tier|phan|loai|hang muc)/.test(n)) {
            return 'pts';
        }

        return null;
    }

    function looksLikeVideo(str) {
        const s = cleanCell(str);
        if (!s) return false;
        return /\.(mp4|webm|ogg|mov|mkv|avi|m4v)(\?.*)?$/i.test(s) ||
            /^\/videos\//i.test(s) ||
            /^https?:\/\/.+/i.test(s) ||
            /^[a-zA-Z]:\\.+\\.+/.test(s);
    }

    function isLikelyHeaderRow(row) {
        if (!row || !row.length) return false;
        let qCount = 0;
        let knownCount = 0;
        for (let c = 0; c < row.length; c++) {
            const role = classifyHeaderCell(row[c]);
            if (role) {
                knownCount++;
                if (role === 'q') qCount++;
            }
        }
        return qCount >= 1 && knownCount >= 2;
    }

    function getNonEmptyCells(row) {
        const out = [];
        if (!row) return out;
        for (let c = 0; c < row.length; c++) {
            const txt = cleanCell(row[c]);
            if (txt) out.push({ col: c, text: txt });
        }
        return out;
    }

    /**
     * Convert a SheetJS worksheet to a 2D array while intelligently handling merged cells:
     * - Vertical merges (same column, multi-row): propagate value downward (great for merged Points column!)
     * - Horizontal merges in top rows (banner rows): kept in `hMerges` metadata so group headers map cleanly.
     */
    function extractSheetMatrix(ws, XLSXLib) {
        const raw = XLSXLib.utils.sheet_to_json(ws, { header: 1, defval: '' });
        const merges = ws['!merges'] || [];
        const verticalMergeCols = new Set();

        for (const m of merges) {
            const r1 = m.s.r, r2 = m.e.r, c1 = m.s.c, c2 = m.e.c;
            const topVal = (raw[r1] && raw[r1][c1] !== undefined) ? raw[r1][c1] : '';
            if (c1 === c2 && r2 > r1 && cleanCell(topVal)) {
                verticalMergeCols.add(c1);
                for (let r = r1 + 1; r <= r2; r++) {
                    if (!raw[r]) raw[r] = [];
                    if (!cleanCell(raw[r][c1])) raw[r][c1] = topVal;
                }
            }
        }

        return { matrix: raw, merges, verticalMergeCols };
    }

    function buildQuestionItem(row, colMap, defaultStt) {
        let q = colMap.q !== undefined ? cleanCell(row[colMap.q]) : '';
        let a = colMap.a !== undefined ? cleanCell(row[colMap.a]) : '';
        const exp = colMap.exp !== undefined ? cleanCell(row[colMap.exp]) : '';
        const vid = colMap.vid !== undefined ? cleanCell(row[colMap.vid]) : '';
        const sttRaw = colMap.stt !== undefined ? cleanCell(row[colMap.stt]) : '';

        // Append multiple-choice options A/B/C/D if present
        const optLines = [];
        if (colMap.optA !== undefined && cleanCell(row[colMap.optA])) optLines.push('A. ' + cleanCell(row[colMap.optA]));
        if (colMap.optB !== undefined && cleanCell(row[colMap.optB])) optLines.push('B. ' + cleanCell(row[colMap.optB]));
        if (colMap.optC !== undefined && cleanCell(row[colMap.optC])) optLines.push('C. ' + cleanCell(row[colMap.optC]));
        if (colMap.optD !== undefined && cleanCell(row[colMap.optD])) optLines.push('D. ' + cleanCell(row[colMap.optD]));
        if (q && optLines.length > 0) {
            q = q + '\n' + optLines.join('\n');
        }

        // Merge separate Explanation column into Answer cleanly
        if (exp) {
            a = a ? (a + '\nGiải thích: ' + exp) : exp;
        }

        if (!q && !a) return null;

        // Skip accidentally repeated header rows inside data
        if (classifyHeaderCell(q) === 'q' && (!a || classifyHeaderCell(a) === 'a')) {
            return null;
        }

        return {
            stt: sttRaw || String(defaultStt),
            q: q,
            a: a,
            vid: vid,
            isValid: Boolean(q)
        };
    }

    function mapSingleGroupColumns(headerRow, startCol, endCol) {
        const colMap = {};
        for (let c = startCol; c <= endCol; c++) {
            const role = classifyHeaderCell(headerRow[c]);
            if (role && colMap[role] === undefined) {
                colMap[role] = c;
            }
        }
        return colMap;
    }

    /**
     * Find the point bucket for a column span by inspecting banner rows above the header row
     * (including horizontal merges covering that column span).
     */
    function findBannerPointsForSpan(matrix, merges, headerRowIdx, startCol, endCol) {
        for (let r = headerRowIdx - 1; r >= Math.max(0, headerRowIdx - 5); r--) {
            const row = matrix[r] || [];
            // Check cells directly inside span
            for (let c = startCol; c <= endCol; c++) {
                const pt = detectPointBucket(row[c], { isBanner: true });
                if (pt) return pt;
            }
            // Check horizontal merges overlapping span
            for (const m of (merges || [])) {
                if (m.s.r <= r && m.e.r >= r && m.s.c <= endCol && m.e.c >= startCol) {
                    const val = (matrix[m.s.r] && matrix[m.s.r][m.s.c]) || '';
                    const pt = detectPointBucket(val, { isBanner: true });
                    if (pt) return pt;
                }
            }
        }
        return null;
    }

    /**
     * Strategy A: Horizontal Multi-Group Table (e.g. 10đ | 20đ | 40đ side-by-side)
     */
    function tryParseHorizontalGroups(sheetObj) {
        const { matrix, merges } = sheetObj;
        let headerRowIdx = -1;
        let qCols = [];

        const scanLimit = Math.min(matrix.length, 20);
        for (let r = 0; r < scanLimit; r++) {
            const row = matrix[r] || [];
            const foundQ = [];
            for (let c = 0; c < row.length; c++) {
                if (classifyHeaderCell(row[c]) === 'q') foundQ.push(c);
            }
            if (foundQ.length >= 2) {
                headerRowIdx = r;
                qCols = foundQ;
                break;
            }
        }

        if (headerRowIdx === -1 || qCols.length < 2) return null;

        const headerRow = matrix[headerRowIdx];
        const maxCol = Math.max(headerRow.length - 1, qCols[qCols.length - 1] + 4);

        // Compute clean column boundaries for each horizontal group
        const groups = [];
        for (let g = 0; g < qCols.length; g++) {
            const qCol = qCols[g];
            // Check if column immediately left of qCol is 'stt'
            let startCol = qCol;
            const prevLimit = g === 0 ? 0 : (groups[g - 1].endCol + 1);
            if (qCol - 1 >= prevLimit && classifyHeaderCell(headerRow[qCol - 1]) === 'stt') {
                startCol = qCol - 1;
            }

            let endCol = maxCol;
            if (g < qCols.length - 1) {
                const nextQ = qCols[g + 1];
                const nextHasStt = classifyHeaderCell(headerRow[nextQ - 1]) === 'stt';
                endCol = nextHasStt ? (nextQ - 2) : (nextQ - 1);
            }

            const colMap = mapSingleGroupColumns(headerRow, startCol, endCol);
            // If answer column wasn't explicitly named, assume qCol + 1 if within span
            if (colMap.a === undefined && qCol + 1 <= endCol) colMap.a = qCol + 1;
            if (colMap.vid === undefined && colMap.a !== undefined && colMap.a + 1 <= endCol) {
                // Only map vid if header cell isn't empty or looks like video in data
                const nextHeader = cleanCell(headerRow[colMap.a + 1]);
                if (nextHeader || classifyHeaderCell(nextHeader) === 'vid') {
                    colMap.vid = colMap.a + 1;
                }
            }

            const bannerPts = findBannerPointsForSpan(matrix, merges, headerRowIdx, startCol, endCol);
            groups.push({ startCol, endCol, colMap, pts: bannerPts });
        }

        // Assign default points [10, 20, 40] for any group without an explicit banner
        const usedPts = new Set(groups.map(g => g.pts).filter(Boolean));
        const remainingPts = VALID_POINTS.filter(p => !usedPts.has(p));
        for (const g of groups) {
            if (!g.pts) {
                g.pts = remainingPts.shift() || 10;
            }
        }

        const questions = { 10: [], 20: [], 40: [] };
        const warnings = [];

        for (let r = headerRowIdx + 1; r < matrix.length; r++) {
            const row = matrix[r] || [];
            if (getNonEmptyCells(row).length === 0) continue;

            for (const g of groups) {
                const item = buildQuestionItem(row, g.colMap, questions[g.pts].length + 1);
                if (item) {
                    if (!item.isValid) warnings.push(`Dòng ${r + 1} (${g.pts}đ): Thiếu nội dung câu hỏi.`);
                    questions[g.pts].push(item);
                }
            }
        }

        const total = questions[10].length + questions[20].length + questions[40].length;
        if (total === 0) return null;

        return {
            questions,
            strategy: 'horizontal_groups',
            strategyLabel: `Bảng ngang ${groups.length} gói điểm song song (tự nhận diện vị trí cột)`,
            warnings
        };
    }

    /**
     * Strategy B: Vertical Stacked Sections inside 1 sheet
     * (e.g., banner row "GÓI 10 ĐIỂM" -> rows -> "GÓI 20 ĐIỂM" -> rows -> "GÓI 40 ĐIỂM" -> rows)
     */
    function tryParseVerticalSections(sheetObj) {
        const { matrix } = sheetObj;
        const sectionRows = [];

        for (let r = 0; r < matrix.length; r++) {
            const cells = getNonEmptyCells(matrix[r]);
            if (cells.length === 0 || cells.length > 2) continue;
            // Make sure it's not a normal data row with long question text
            if (cells.some(c => c.text.length > 65)) continue;
            // Make sure it's not a table column header row
            if (isLikelyHeaderRow(matrix[r])) continue;

            const combined = cells.map(c => c.text).join(' ');
            const pt = detectPointBucket(combined, { isBanner: true });
            if (pt) {
                sectionRows.push({ rowIdx: r, pts: pt, label: combined });
            }
        }

        const distinctPts = new Set(sectionRows.map(s => s.pts));
        if (distinctPts.size < 2) return null;

        const questions = { 10: [], 20: [], 40: [] };
        const warnings = [];
        let globalColMap = null;

        // Check if there is a master header row above the first section
        for (let r = 0; r < sectionRows[0].rowIdx; r++) {
            if (isLikelyHeaderRow(matrix[r])) {
                globalColMap = mapSingleGroupColumns(matrix[r], 0, matrix[r].length - 1);
                break;
            }
        }

        for (let s = 0; s < sectionRows.length; s++) {
            const sec = sectionRows[s];
            const nextRow = s < sectionRows.length - 1 ? sectionRows[s + 1].rowIdx : matrix.length;
            let colMap = globalColMap;
            let dataStart = sec.rowIdx + 1;

            // Check if this section has its own header row right below the banner
            for (let r = sec.rowIdx + 1; r < Math.min(nextRow, sec.rowIdx + 4); r++) {
                if (isLikelyHeaderRow(matrix[r])) {
                    colMap = mapSingleGroupColumns(matrix[r], 0, matrix[r].length - 1);
                    dataStart = r + 1;
                    break;
                }
            }

            if (!colMap) {
                colMap = inferColumnsFromSampleRows(matrix.slice(dataStart, nextRow), false);
            }
            if (!colMap || colMap.q === undefined) continue;

            for (let r = dataStart; r < nextRow; r++) {
                const row = matrix[r] || [];
                if (getNonEmptyCells(row).length === 0) continue;
                const item = buildQuestionItem(row, colMap, questions[sec.pts].length + 1);
                if (item) {
                    if (!item.isValid) warnings.push(`Dòng ${r + 1} (${sec.pts}đ): Thiếu nội dung câu hỏi.`);
                    questions[sec.pts].push(item);
                }
            }
        }

        const total = questions[10].length + questions[20].length + questions[40].length;
        if (total === 0) return null;

        return {
            questions,
            strategy: 'vertical_sections',
            strategyLabel: 'Bảng xếp dọc theo từng phần điểm (Gói 10đ → 20đ → 40đ)',
            warnings
        };
    }

    /**
     * Strategy C: Flat Single Table with a Points/Difficulty column in ANY column order
     */
    function tryParseFlatTable(sheetObj, forcedPoints) {
        const { matrix } = sheetObj;
        let headerRowIdx = -1;
        let colMap = null;

        const scanLimit = Math.min(matrix.length, 20);
        for (let r = 0; r < scanLimit; r++) {
            if (isLikelyHeaderRow(matrix[r])) {
                headerRowIdx = r;
                colMap = mapSingleGroupColumns(matrix[r], 0, matrix[r].length - 1);
                break;
            }
        }

        if (headerRowIdx === -1 || !colMap || colMap.q === undefined) return null;
        if (!forcedPoints && colMap.pts === undefined) return null;

        const questions = { 10: [], 20: [], 40: [] };
        const warnings = [];
        let lastKnownPts = forcedPoints || null;

        for (let r = headerRowIdx + 1; r < matrix.length; r++) {
            const row = matrix[r] || [];
            if (getNonEmptyCells(row).length === 0) continue;

            let pts = forcedPoints || null;
            if (!pts && colMap.pts !== undefined) {
                const rawPts = cleanCell(row[colMap.pts]);
                if (rawPts) {
                    pts = detectPointBucket(rawPts, { isPointsCol: true });
                    if (pts) {
                        lastKnownPts = pts;
                    } else {
                        warnings.push(`Dòng ${r + 1}: Mức điểm "${rawPts}" không chuẩn (chỉ hỗ trợ 10/20/40) — tạm xếp vào 10đ.`);
                        pts = 10;
                    }
                } else if (lastKnownPts) {
                    // Sparse / vertically merged point column carry-forward
                    pts = lastKnownPts;
                } else {
                    pts = 10;
                    warnings.push(`Dòng ${r + 1}: Bỏ trống cột Điểm — tạm xếp vào 10đ.`);
                }
            }

            const item = buildQuestionItem(row, colMap, questions[pts].length + 1);
            if (item) {
                if (!item.isValid) warnings.push(`Dòng ${r + 1} (${pts}đ): Thiếu nội dung câu hỏi.`);
                questions[pts].push(item);
            }
        }

        const total = questions[10].length + questions[20].length + questions[40].length;
        if (total === 0) return null;

        return {
            questions,
            strategy: forcedPoints ? 'single_sheet_fixed' : 'flat_table',
            strategyLabel: forcedPoints
                ? `Bảng đơn (${forcedPoints} điểm)`
                : 'Bảng phẳng 1 danh sách có cột Điểm / Độ khó (linh hoạt thứ tự cột)',
            warnings
        };
    }

    /**
     * Heuristic column inference for headerless sheets/sections
     */
    function inferColumnsFromSampleRows(rows, expectPointsCol) {
        const nonEmpty = rows.filter(r => getNonEmptyCells(r).length >= 2).slice(0, 25);
        if (nonEmpty.length === 0) return null;

        let maxCols = 0;
        for (const r of nonEmpty) maxCols = Math.max(maxCols, r.length);

        const stats = [];
        for (let c = 0; c < maxCols; c++) {
            let filled = 0, sttLike = 0, ptsLike = 0, vidLike = 0, totalLen = 0;
            for (const r of nonEmpty) {
                const v = cleanCell(r[c]);
                if (!v) continue;
                filled++;
                totalLen += v.length;
                if (/^\d{1,3}$/.test(v) && parseInt(v, 10) <= 500) sttLike++;
                if (detectPointBucket(v, { isPointsCol: true }) !== null) ptsLike++;
                if (looksLikeVideo(v)) vidLike++;
            }
            if (filled === 0) continue;
            stats.push({
                col: c,
                filled,
                avgLen: totalLen / filled,
                sttRatio: sttLike / filled,
                ptsRatio: ptsLike / filled,
                vidRatio: vidLike / filled
            });
        }

        const colMap = {};
        const used = new Set();

        // 1. Points column (if expected & high confidence)
        if (expectPointsCol) {
            const ptsCand = stats
                .filter(s => s.ptsRatio >= 0.7 && s.avgLen <= 20)
                .sort((a, b) => b.ptsRatio - a.ptsRatio)[0];
            if (ptsCand) {
                colMap.pts = ptsCand.col;
                used.add(ptsCand.col);
            }
        }

        // 2. Video column
        const vidCand = stats
            .filter(s => !used.has(s.col) && s.vidRatio >= 0.5)
            .sort((a, b) => b.vidRatio - a.vidRatio)[0];
        if (vidCand) {
            colMap.vid = vidCand.col;
            used.add(vidCand.col);
        }

        // 3. STT column (sequential small integers, short length)
        const sttCand = stats
            .filter(s => !used.has(s.col) && s.sttRatio >= 0.8 && s.avgLen <= 4)
            .sort((a, b) => a.col - b.col)[0];
        if (sttCand) {
            colMap.stt = sttCand.col;
            used.add(sttCand.col);
        }

        // 4. Remaining text columns: longest avgLen or leftmost text col = Question, next = Answer
        const textCols = stats.filter(s => !used.has(s.col)).sort((a, b) => a.col - b.col);
        if (textCols.length >= 1) {
            colMap.q = textCols[0].col;
        }
        if (textCols.length >= 2) {
            colMap.a = textCols[1].col;
        }
        if (textCols.length >= 3 && colMap.vid === undefined) {
            colMap.vid = textCols[2].col;
        }

        return colMap.q !== undefined ? colMap : null;
    }

    /**
     * Strategy D: Multi-Sheet Workbook (e.g. Sheet "10 Điểm", "20 Điểm", "40 Điểm")
     */
    function tryParseMultiSheet(sheets) {
        const mapped = [];
        for (const s of sheets) {
            if (isGuideSheetName(s.name)) continue;
            let pt = detectPointBucket(s.name, { isSheetName: true });
            if (!pt && s.matrix.length > 0) {
                // Check first 2 rows for a clear sheet title banner
                for (let r = 0; r < Math.min(2, s.matrix.length); r++) {
                    const cells = getNonEmptyCells(s.matrix[r]);
                    if (cells.length === 1) {
                        const bPt = detectPointBucket(cells[0].text, { isBanner: true });
                        if (bPt) { pt = bPt; break; }
                    }
                }
            }
            if (pt) mapped.push({ sheet: s, pts: pt });
        }

        const distinctPts = new Set(mapped.map(m => m.pts));
        if (mapped.length < 2 || distinctPts.size < 2) return null;

        const questions = { 10: [], 20: [], 40: [] };
        const warnings = [];
        const sheetsUsed = [];

        for (const entry of mapped) {
            const { sheet, pts } = entry;
            let res = tryParseFlatTable(sheet, pts);
            if (!res) {
                // Headerless sheet for this point level
                const colMap = inferColumnsFromSampleRows(sheet.matrix, false);
                if (colMap) {
                    const localWarnings = [];
                    const localList = [];
                    for (let r = 0; r < sheet.matrix.length; r++) {
                        const row = sheet.matrix[r] || [];
                        if (getNonEmptyCells(row).length === 0) continue;
                        // Skip single-cell title banners
                        const ne = getNonEmptyCells(row);
                        if (ne.length === 1 && detectPointBucket(ne[0].text, { isBanner: true })) continue;
                        const item = buildQuestionItem(row, colMap, localList.length + 1);
                        if (item) localList.push(item);
                    }
                    if (localList.length > 0) {
                        res = { questions: { 10: [], 20: [], 40: [] }, warnings: localWarnings };
                        res.questions[pts] = localList;
                    }
                }
            }
            if (res) {
                sheetsUsed.push(`${sheet.name} (${pts}đ)`);
                for (const p of VALID_POINTS) {
                    questions[p].push(...res.questions[p]);
                }
                warnings.push(...res.warnings);
            }
        }

        const total = questions[10].length + questions[20].length + questions[40].length;
        if (total === 0) return null;

        return {
            questions,
            strategy: 'multi_sheet',
            strategyLabel: `Nhiều Sheet theo gói điểm (${sheetsUsed.join(', ')})`,
            warnings
        };
    }

    /**
     * Strategy E: Headerless Fallback on primary sheet
     */
    function tryParseHeaderlessFallback(sheetObj) {
        const { matrix } = sheetObj;
        const colMap = inferColumnsFromSampleRows(matrix, true);
        if (!colMap || colMap.q === undefined) return null;

        const questions = { 10: [], 20: [], 40: [] };
        const warnings = ['Không tìm thấy dòng tiêu đề rõ ràng — hệ thống đã tự suy đoán cột từ dữ liệu. Vui lòng kiểm tra nhanh ở bảng Preview.'];
        let lastPts = 10;

        for (let r = 0; r < matrix.length; r++) {
            const row = matrix[r] || [];
            if (getNonEmptyCells(row).length === 0) continue;
            let pts = lastPts;
            if (colMap.pts !== undefined) {
                const rawP = cleanCell(row[colMap.pts]);
                const detected = detectPointBucket(rawP, { isPointsCol: true });
                if (detected) {
                    pts = detected;
                    lastPts = detected;
                }
            }
            const item = buildQuestionItem(row, colMap, questions[pts].length + 1);
            if (item) questions[pts].push(item);
        }

        const total = questions[10].length + questions[20].length + questions[40].length;
        if (total === 0) return null;

        return {
            questions,
            strategy: 'headerless_fallback',
            strategyLabel: 'Tự suy đoán cột không cần dòng tiêu đề (Fallback thông minh)',
            warnings
        };
    }

    /**
     * Parse a single 2D matrix (CSV or single worksheet) using all single-sheet strategies
     */
    function parseSheetObject(sheetObj) {
        // 1. Horizontal multi-group (classic & flexible variants)
        const horiz = tryParseHorizontalGroups(sheetObj);
        if (horiz) return horiz;

        // 2. Vertical stacked sections inside 1 sheet
        const vert = tryParseVerticalSections(sheetObj);
        if (vert) return vert;

        // 3. Flat table with Points/Difficulty column
        const flat = tryParseFlatTable(sheetObj, null);
        if (flat) return flat;

        // 4. Flat table WITHOUT Points column (put into 10đ + warn so user can reassign in Preview!)
        const noPtsFlat = tryParseFlatTable(sheetObj, 10);
        if (noPtsFlat) {
            noPtsFlat.strategy = 'flat_no_points';
            noPtsFlat.strategyLabel = 'Bảng đơn không có cột Điểm (tạm xếp 10đ — có thể đổi gói ngay trong Preview)';
            noPtsFlat.warnings.unshift('Bảng không có cột Điểm/Độ khó — tất cả câu tạm xếp vào gói 10 điểm. Bạn có thể đổi gói điểm từng câu ở bảng bên dưới.');
            return noPtsFlat;
        }

        // 5. Headerless heuristic fallback
        return tryParseHeaderlessFallback(sheetObj);
    }

    /**
     * Main entry point for SheetJS Workbook objects
     */
    function parseWorkbook(workbook, XLSXLib) {
        const lib = XLSXLib || (typeof XLSX !== 'undefined' ? XLSX : null);
        if (!lib) throw new Error('Thiếu thư viện đọc Excel (SheetJS).');

        const sheets = (workbook.SheetNames || []).map(name => {
            const ws = workbook.Sheets[name];
            const { matrix, merges, verticalMergeCols } = extractSheetMatrix(ws, lib);
            return { name, matrix, merges, verticalMergeCols };
        });

        // Tự động trích xuất sheet Câu Hỏi Phụ (nếu có)
        const tiebreakQuestions = [];
        const mainSheets = [];
        for (const s of sheets) {
            if (isTieBreakSheetName(s.name)) {
                const tbRes = tryParseFlatTable(s, 10) || tryParseHeaderlessFallback(s);
                if (tbRes && tbRes.questions) {
                    for (const p of VALID_POINTS) {
                        (tbRes.questions[p] || []).forEach(item => {
                            if (cleanCell(item.q)) {
                                tiebreakQuestions.push({ q: cleanCell(item.q), a: cleanCell(item.a), vid: cleanCell(item.vid) });
                            }
                        });
                    }
                }
            } else {
                mainSheets.push(s);
            }
        }

        // Priority 1: Multi-sheet by point level (10đ / 20đ / 40đ)
        const multi = tryParseMultiSheet(mainSheets);
        if (multi) {
            multi.tiebreak = tiebreakQuestions;
            return finalizeResult(multi);
        }

        // Priority 2: Scan non-guide sheets in order and pick the richest valid parse
        let best = null;
        let bestCount = 0;

        for (const s of mainSheets) {
            if (isGuideSheetName(s.name)) continue;
            const res = parseSheetObject(s);
            if (res) {
                const count = res.questions[10].length + res.questions[20].length + res.questions[40].length;
                if (count > bestCount) {
                    best = res;
                    bestCount = count;
                }
            }
        }

        if (best) {
            best.tiebreak = tiebreakQuestions;
            return finalizeResult(best);
        }

        throw new Error(
            'Không nhận diện được câu hỏi trong file! Hãy đảm bảo file có ít nhất cột Câu hỏi & Đáp án (hỗ trợ 1 bảng có cột Điểm, 3 Sheet 10đ/20đ/40đ, 3 nhóm ngang, hoặc chia phần dọc).'
        );
    }

    /**
     * RFC-4180 compliant CSV/TSV parser (supports quotes, newlines inside quotes, UTF-8 BOM, ; or , or \t)
     */
    function parseCsvText(csvText) {
        const text = String(csvText || '').replace(/^\uFEFF/, '');
        const firstLine = text.split(/\r?\n/)[0] || '';
        const sep = (firstLine.split('\t').length > 2) ? '\t'
            : ((firstLine.split(';').length > firstLine.split(',').length) ? ';' : ',');

        const rows = [];
        let row = [];
        let cell = '';
        let inQuotes = false;

        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (inQuotes) {
                if (ch === '"') {
                    if (text[i + 1] === '"') { cell += '"'; i++; }
                    else { inQuotes = false; }
                } else {
                    cell += ch;
                }
            } else {
                if (ch === '"') {
                    inQuotes = true;
                } else if (ch === sep) {
                    row.push(cell);
                    cell = '';
                } else if (ch === '\r') {
                    if (text[i + 1] === '\n') i++;
                    row.push(cell);
                    rows.push(row);
                    row = [];
                    cell = '';
                } else if (ch === '\n') {
                    row.push(cell);
                    rows.push(row);
                    row = [];
                    cell = '';
                } else {
                    cell += ch;
                }
            }
        }
        if (cell.length > 0 || row.length > 0) {
            row.push(cell);
            rows.push(row);
        }

        const res = parseSheetObject({ name: 'CSV', matrix: rows, merges: [] });
        if (!res) throw new Error('Không nhận diện được câu hỏi trong file CSV.');
        res.strategyLabel = 'CSV — ' + res.strategyLabel;
        return finalizeResult(res);
    }

    /**
     * Flexible JSON Question Bank parser (supports {10,20,40}, {questions:{10,20,40}}, or flat array)
     */
    function parseJsonText(jsonText) {
        const parsed = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText;
        const questions = { 10: [], 20: [], 40: [] };
        const warnings = [];

        const src = (parsed && parsed.questions && typeof parsed.questions === 'object') ? parsed.questions : parsed;

        if (Array.isArray(src)) {
            src.forEach((item, idx) => {
                if (!item || typeof item !== 'object') return;
                const pt = detectPointBucket(item.points ?? item.pts ?? item.diem ?? item.level ?? 10, { isPointsCol: true }) || 10;
                const q = cleanCell(item.q ?? item.question ?? item.cauHoi ?? '');
                const a = cleanCell(item.a ?? item.answer ?? item.dapAn ?? '');
                const vid = cleanCell(item.vid ?? item.video ?? item.media ?? '');
                if (q || a) {
                    questions[pt].push({ stt: String(item.stt ?? (questions[pt].length + 1)), q, a, vid, isValid: Boolean(q) });
                }
            });
        } else if (src && typeof src === 'object') {
            for (const p of VALID_POINTS) {
                const list = src[p] || src[String(p)] || [];
                if (Array.isArray(list)) {
                    list.forEach((item, idx) => {
                        if (!item) return;
                        const q = cleanCell(item.q ?? item.question ?? '');
                        const a = cleanCell(item.a ?? item.answer ?? '');
                        const vid = cleanCell(item.vid ?? item.video ?? '');
                        if (q || a) {
                            questions[p].push({ stt: String(item.stt ?? (idx + 1)), q, a, vid, isValid: Boolean(q) });
                        }
                    });
                }
            }
        }

        const total = questions[10].length + questions[20].length + questions[40].length;
        if (total === 0) throw new Error('File JSON không chứa câu hỏi hợp lệ (cần định dạng { 10: [...], 20: [...], 40: [...] } hoặc mảng câu hỏi).');

        return finalizeResult({
            questions,
            strategy: 'json',
            strategyLabel: 'Định dạng JSON Econova',
            warnings
        });
    }

    function finalizeResult(res) {
        for (const p of VALID_POINTS) {
            res.questions[p] = (res.questions[p] || []).map((item, idx) => ({
                id: item.id || ('q_' + p + '_' + idx + '_' + Math.random().toString(36).slice(2, 7)),
                stt: item.stt || String(idx + 1),
                q: cleanCell(item.q),
                a: cleanCell(item.a),
                vid: cleanCell(item.vid),
                isValid: Boolean(cleanCell(item.q))
            }));
        }
        res.tiebreak = (res.tiebreak || []).map((item, idx) => ({
            stt: String(idx + 1),
            q: cleanCell(item.q),
            a: cleanCell(item.a),
            vid: cleanCell(item.vid)
        })).filter(x => x.q);
        res.stats = {
            10: res.questions[10].length,
            20: res.questions[20].length,
            40: res.questions[40].length,
            tiebreak: res.tiebreak.length,
            total: res.questions[10].length + res.questions[20].length + res.questions[40].length
        };
        res.warnings = res.warnings || [];
        return res;
    }

    /**
     * Export any Econova questionBank ({10,20,40}) to a clean multi-sheet Excel workbook (.xlsx)
     * directly in the browser using SheetJS!
     */
    function exportQuestionBankToXlsx(questionBank, filename, XLSXLib) {
        const lib = XLSXLib || (typeof XLSX !== 'undefined' ? XLSX : null);
        if (!lib) throw new Error('Thư viện Excel đang tải, vui lòng thử lại sau 2 giây!');

        const wb = lib.utils.book_new();
        const flatRows = [['STT', 'Mức Điểm', 'Câu Hỏi', 'Đáp Án & Giải Thích', 'Link Video']];
        let globalIdx = 1;
        for (const pts of VALID_POINTS) {
            const list = (questionBank && (questionBank[pts] || questionBank[String(pts)])) || [];
            for (const item of list) {
                flatRows.push([globalIdx++, pts, item.q || '', item.a || '', item.vid || '']);
            }
        }
        const wsMain = lib.utils.aoa_to_sheet(flatRows);
        wsMain['!cols'] = [{ wch: 6 }, { wch: 12 }, { wch: 58 }, { wch: 46 }, { wch: 24 }];
        lib.utils.book_append_sheet(wb, wsMain, 'Bo_De_Econova');

        const guideRows = [
            ['HƯỚNG DẪN SOẠN ĐỀ ECONOVA SHOW (HỆ THỐNG NHẬN DIỆN LINH HOẠT)'],
            ['Hệ thống tự động nhận diện cả 4 bố cục sau khi tải file .xlsx / .xls / .csv / .json:'],
            ['1. Bảng 1 danh sách (Flat Table — Khuyên dùng): Cột [STT | Mức Điểm (10/20/40 hoặc Dễ/TB/Khó) | Câu Hỏi | Đáp Án | Link Video] theo bất kỳ thứ tự nào.'],
            ['2. 3 Sheet riêng biệt: Đặt tên sheet chứa 10 / 20 / 40 hoặc Dễ / Trung bình / Khó (Easy / Medium / Hard).'],
            ['3. Bảng ngang 3 gói (Mẫu Econova cũ): 3 cụm 10đ - 20đ - 40đ nằm ngang (có hoặc không có cột A trống / STT / Video đều đọc được).'],
            ['4. Chia phần dọc 1 Sheet: Dòng tiêu đề "GÓI 10 ĐIỂM", "GÓI 20 ĐIỂM", "GÓI 40 ĐIỂM" ngăn cách các phần câu hỏi.'],
            ['Mẹo: Nếu có các cột trắc nghiệm A, B, C, D hoặc cột Giải thích tách riêng, hệ thống cũng tự gộp gọn gàng.']
        ];
        const wsGuide = lib.utils.aoa_to_sheet(guideRows);
        wsGuide['!cols'] = [{ wch: 110 }];
        lib.utils.book_append_sheet(wb, wsGuide, 'Huong_Dan');

        lib.writeFile(wb, filename || 'ECONOVA_Bo_De_Xuat.xlsx');
    }

    return {
        parseWorkbook,
        parseSheetObject,
        parseCsvText,
        parseJsonText,
        exportQuestionBankToXlsx,
        detectPointBucket,
        classifyHeaderCell,
        normText
    };
}));
