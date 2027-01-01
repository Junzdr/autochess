(function () {
    const board = document.querySelector("wc-chess-board");

    if (board && board.game && typeof board.game.getFEN === "function") {
        const fen = board.game.getFEN();
        const playingAsCode =
            typeof board.game.getPlayingAs === "function"
                ? board.game.getPlayingAs()
                : null;

        let playerColor;
        if (playingAsCode === 2) {
            playerColor = "b";
        } else if (playingAsCode === 1) {
            playerColor = "w";
        } else {
            playerColor = board.classList.contains("flipped") ? "b" : "w";
        }

        window.postMessage(
            {
                type: "CHESS_FEN_REPLY",
                fen: fen,
                playingAs: playingAsCode,
                playerColor: playerColor
            },
            "*"
        );
    } else {
        window.postMessage(
            {
                type: "CHESS_FEN_REPLY",
                fen: null,
                playingAs: null,
                playerColor: null
            },
            "*"
        );
    }
})();