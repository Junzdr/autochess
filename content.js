let LAST_PROCESSED_KEY = "";
let stockfish = null;
let blobUrlToRevoke = null;

let engineReady = false;
let isSearching = false;
let stopSent = false;
let activeSearchKey = "";
let queuedSearch = null;
let desiredKey = "";

let isPlayerTurn = false;
let lastBestMove = null;
let readyTimeoutId = null;
let searchWatchdogId = null;

let isFetchingFen = false;
let pendingRecheck = false;
let currentBoard = null;
let boardObserver = null;

// Cấu hình vẽ mũi tên tốc độ cao
const ARROW_STYLE = {
    color: "#00e5ff",
    opacity: "0.85",
    width: "1.2%"
};

function removeOldArrow() {
    const oldArrow = document.getElementById("stockfish-suggested-arrow");
    if (oldArrow) oldArrow.remove();
}

function stopCurrentSearch() {
    if (stockfish && isSearching && !stopSent) {
        stopSent = true;
        stockfish.postMessage("stop");
    }
}

function startSearch(positionKey, fen) {
    if (!stockfish || !engineReady) return;

    if (searchWatchdogId) {
        clearTimeout(searchWatchdogId);
        searchWatchdogId = null;
    }

    isSearching = true;
    stopSent = false;
    activeSearchKey = positionKey;
    LAST_PROCESSED_KEY = positionKey;
    lastBestMove = null;
    queuedSearch = null;

    console.log("%c🧠 [SF] Bắt đầu tính:", "color: #ffaa00;", positionKey);
    stockfish.postMessage(`position fen ${fen}`);
    stockfish.postMessage("go movetime 150");

    searchWatchdogId = setTimeout(() => {
        if (isSearching && activeSearchKey === positionKey) {
            console.warn("[SF] Quá 2.5s chưa thấy bestmove cho thế cờ:", positionKey);
        }
    }, 2500);
}

// ========================================================
// 1. BƠM CODE LẤY FEN & MÀU QUÂN (CÓ TIMEOUT + DỌN DẸP)
// ========================================================
function getFenFromCore() {
    return new Promise((resolve) => {
        if (!chrome.runtime || !chrome.runtime.id) {
            resolve(null);
            return;
        }

        const script = document.createElement("script");
        script.src = chrome.runtime.getURL("inject.js");

        let finished = false;
        const cleanup = (result) => {
            if (finished) return;
            finished = true;
            clearTimeout(timeoutId);
            window.removeEventListener("message", handleMessage);
            script.remove();
            resolve(result);
        };

        const handleMessage = (event) => {
            if (
                event.source === window &&
                event.data &&
                event.data.type === "CHESS_FEN_REPLY"
            ) {
                if (event.data.fen && event.data.playerColor) {
                    cleanup({
                        fen: event.data.fen,
                        playingAs: event.data.playingAs,
                        playerColor: event.data.playerColor
                    });
                } else {
                    cleanup(null);
                }
            }
        };

        const timeoutId = setTimeout(() => cleanup(null), 500);

        script.onerror = () => cleanup(null);
        window.addEventListener("message", handleMessage);
        (document.head || document.documentElement).appendChild(script);
    });
}

// ========================================================
// 2. KHỞI TẠO STOCKFISH (HÀNG ĐỢI ĐƠN + BẮT LỖI WORKER)
// ========================================================
async function initStockfish() {
    if (!chrome.runtime || !chrome.runtime.id) return;

    const stockfishUrl = chrome.runtime.getURL("stockfish.js");
    try {
        const response = await fetch(stockfishUrl);
        if (!response.ok) {
            throw new Error(`HTTP ${response.status} khi tải stockfish.js`);
        }

        const code = await response.text();
        console.log(`%c📦 [SF] Đã tải stockfish.js (${code.length} ký tự)`, "color: #a0a0a0;");

        const blob = new Blob([code], { type: "application/javascript" });
        const blobUrl = URL.createObjectURL(blob);
        blobUrlToRevoke = blobUrl;

        stockfish = new Worker(blobUrl);

        stockfish.onerror = function (err) {
            console.error(
                "%c❌ Lỗi bên trong Worker Stockfish:",
                "color: #ff4d4f; font-weight: bold;",
                err.message || err,
                err
            );
        };

        stockfish.onmessageerror = function (err) {
            console.error(
                "%c❌ Lỗi đọc dữ liệu từ Worker Stockfish:",
                "color: #ff4d4f; font-weight: bold;",
                err
            );
        };

        stockfish.onmessage = function (event) {
            const message = typeof event.data === "string" ? event.data.trim() : "";
            if (!message) return;

            if (message === "uciok") {
                console.log("%c✅ [SF] Nhận uciok", "color: #7cfc00;");
                stockfish.postMessage("setoption name Threads value 1");
                stockfish.postMessage("setoption name Hash value 32");
                stockfish.postMessage("isready");
                return;
            }

            if (message === "readyok") {
                engineReady = true;
                if (readyTimeoutId) {
                    clearTimeout(readyTimeoutId);
                    readyTimeoutId = null;
                }
                if (blobUrlToRevoke) {
                    URL.revokeObjectURL(blobUrlToRevoke);
                    blobUrlToRevoke = null;
                }
                console.log(
                    "%c⚡ Bộ não Stockfish Tốc độ cao đã sẵn sàng (readyok)!",
                    "color: #00ff00; font-weight: bold;"
                );

                if (queuedSearch && isPlayerTurn && queuedSearch.key === desiredKey) {
                    const next = queuedSearch;
                    queuedSearch = null;
                    startSearch(next.key, next.fen);
                } else {
                    analyzePosition();
                }
                return;
            }

            if (message.startsWith("bestmove")) {
                if (searchWatchdogId) {
                    clearTimeout(searchWatchdogId);
                    searchWatchdogId = null;
                }

                const finishedKey = activeSearchKey;
                const bestMove = message.split(/\s+/)[1];
                isSearching = false;
                stopSent = false;
                activeSearchKey = "";

                if (queuedSearch) {
                    const next = queuedSearch;
                    queuedSearch = null;
                    if (isPlayerTurn && next.key === desiredKey) {
                        startSearch(next.key, next.fen);
                    }
                    return;
                }

                if (isPlayerTurn && finishedKey === desiredKey) {
                    console.log("%c🎯 [SF] bestmove:", "color: #00e5ff; font-weight: bold;", bestMove);
                    lastBestMove = bestMove && bestMove !== "(none)" ? bestMove : null;
                    if (lastBestMove) {
                        const moveToDraw = lastBestMove;
                        requestAnimationFrame(() => {
                            if (isPlayerTurn && lastBestMove === moveToDraw) {
                                drawBestMoveArrow(moveToDraw);
                            }
                        });
                    }
                }
                return;
            }

            if (/failed|error|unknown|oom/i.test(message)) {
                console.warn("[SF msg]", message);
            }
        };

        console.log("%c🚀 [SF] Gửi lệnh uci...", "color: #a0a0a0;");
        stockfish.postMessage("uci");

        readyTimeoutId = setTimeout(() => {
            if (!engineReady) {
                console.error(
                    "%c❌ [SF] Quá 5 giây nhưng Stockfish chưa trả readyok! Kiểm tra lại file stockfish.js (cần bản JS độc lập không gọi .wasm rời).",
                    "color: #ff4d4f; font-weight: bold;"
                );
            }
        }, 5000);
    } catch (error) {
        console.error("Lỗi khởi tạo Stockfish:", error);
    }
}

initStockfish();

// ========================================================
// 3. VẼ MŨI TÊN TẬN DỤNG GPU (REQUESTANIMATIONFRAME)
// ========================================================
function drawBestMoveArrow(bestMove) {
    const board = document.querySelector("wc-chess-board");
    if (!board) return;

    removeOldArrow();

    if (!bestMove || bestMove === "(none)" || bestMove.length < 4) return;

    const fromStr = bestMove.substring(0, 2);
    const toStr = bestMove.substring(2, 4);

    const colFrom = fromStr.charCodeAt(0) - 96;
    const rowFrom = parseInt(fromStr[1], 10);
    const colTo = toStr.charCodeAt(0) - 96;
    const rowTo = parseInt(toStr[1], 10);

    if (
        colFrom < 1 || colFrom > 8 ||
        colTo < 1 || colTo > 8 ||
        rowFrom < 1 || rowFrom > 8 ||
        rowTo < 1 || rowTo > 8
    ) {
        return;
    }

    const isFlipped = board.classList.contains("flipped");

    const getPercent = (col, row) => {
        let x = (col - 1) * 12.5 + 6.25;
        let y = (8 - row) * 12.5 + 6.25;
        if (isFlipped) {
            x = 100 - x;
            y = 100 - y;
        }
        return { x, y };
    };

    const ptFrom = getPercent(colFrom, rowFrom);
    const ptTo = getPercent(colTo, rowTo);

    const svgHtml = `<svg id="stockfish-suggested-arrow" style="position: absolute; top: 0; left: 0; width: 100%; height: 100%; pointer-events: none; z-index: 9999; will-change: transform;">
        <defs>
            <marker id="stockfish-arrow-head" markerWidth="5" markerHeight="5" refX="2" refY="2.5" orient="auto">
                <path d="M0,0 L5,2.5 L0,5 Z" fill="${ARROW_STYLE.color}" />
            </marker>
        </defs>
        <line
            x1="${ptFrom.x}%" y1="${ptFrom.y}%"
            x2="${ptTo.x}%" y2="${ptTo.y}%"
            stroke="${ARROW_STYLE.color}"
            stroke-width="${ARROW_STYLE.width}"
            opacity="${ARROW_STYLE.opacity}"
            marker-end="url(#stockfish-arrow-head)"
        />
    </svg>`.trim();

    board.insertAdjacentHTML("beforeend", svgHtml);
    console.log("%c🏹 [SF] Đã vẽ mũi tên:", "color: #00e5ff;", bestMove);
}

// ========================================================
// 4. PHÂN TÍCH THẾ CỜ THEO ĐÚNG MÀU QUÂN REAL-TIME
// ========================================================
async function analyzePosition() {
    if (!stockfish) return;

    if (isFetchingFen) {
        pendingRecheck = true;
        return;
    }

    const board = document.querySelector("wc-chess-board");
    if (!board) return;

    isFetchingFen = true;
    try {
        const gameData = await getFenFromCore();
        if (!gameData || !gameData.fen) return;

        const { fen, playerColor } = gameData;
        const fenParts = fen.trim().split(/\s+/);
        if (fenParts.length < 4) return;

        const turn = fenParts[1];
        const coreFen = fenParts.slice(0, 4).join(" ");
        const positionKey = `${playerColor}|${coreFen}`;
        desiredKey = positionKey;

        if (turn === playerColor) {
            isPlayerTurn = true;

            if (!engineReady) {
                queuedSearch = { key: positionKey, fen };
                return;
            }

            if (isSearching) {
                if (activeSearchKey !== positionKey) {
                    queuedSearch = { key: positionKey, fen };
                    stopCurrentSearch();
                }
                return;
            }

            if (positionKey !== LAST_PROCESSED_KEY) {
                startSearch(positionKey, fen);
            } else if (lastBestMove && !document.getElementById("stockfish-suggested-arrow")) {
                drawBestMoveArrow(lastBestMove);
            }
        } else {
            isPlayerTurn = false;
            LAST_PROCESSED_KEY = positionKey;
            lastBestMove = null;
            queuedSearch = null;
            stopCurrentSearch();
            removeOldArrow();
        }
    } finally {
        isFetchingFen = false;
        if (pendingRecheck) {
            pendingRecheck = false;
            analyzePosition();
        }
    }
}

// ========================================================
// 5. THEO DÕI REALTIME (CHỐNG VÒNG LẶP & TỰ BẮT BÀN CỜ MỚI)
// ========================================================
function isOnlyArrowMutation(mutations) {
    return mutations.every((mutation) => {
        if (mutation.type !== "childList") return false;
        const changedNodes = [
            ...Array.from(mutation.addedNodes),
            ...Array.from(mutation.removedNodes)
        ];
        if (changedNodes.length === 0) return false;
        return changedNodes.every(
            (node) => node.nodeType === 1 && node.id === "stockfish-suggested-arrow"
        );
    });
}

function attachToBoard(board) {
    if (boardObserver) {
        boardObserver.disconnect();
        boardObserver = null;
    }

    currentBoard = board;
    LAST_PROCESSED_KEY = "";
    lastBestMove = null;
    isPlayerTurn = false;
    desiredKey = "";
    queuedSearch = null;
    removeOldArrow();
    stopCurrentSearch();

    console.log(
        "%c⚡ Đã kết nối bàn cờ & kích hoạt chế độ siêu tốc độ!",
        "color: #00ffff; font-weight: bold;"
    );

    analyzePosition();

    boardObserver = new MutationObserver((mutations) => {
        if (isOnlyArrowMutation(mutations)) return;

        const onlyClassChanged = mutations.every((m) => m.type === "attributes");
        if (onlyClassChanged && isPlayerTurn && lastBestMove) {
            requestAnimationFrame(() => drawBestMoveArrow(lastBestMove));
        }

        analyzePosition();
    });

    boardObserver.observe(board, {
        childList: true,
        subtree: false,
        attributes: true,
        attributeFilter: ["class"]
    });
}

setInterval(() => {
    if (!chrome.runtime || !chrome.runtime.id) return;

    const targetBoard = document.querySelector("wc-chess-board");
    if (!targetBoard) {
        if (currentBoard) {
            if (boardObserver) {
                boardObserver.disconnect();
                boardObserver = null;
            }
            currentBoard = null;
            LAST_PROCESSED_KEY = "";
            lastBestMove = null;
            isPlayerTurn = false;
            desiredKey = "";
            queuedSearch = null;
            stopCurrentSearch();
        }
        return;
    }

    if (targetBoard !== currentBoard) {
        attachToBoard(targetBoard);
    } else {
        analyzePosition();
    }
}, 500);