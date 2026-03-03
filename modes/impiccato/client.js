const socket = io('/impiccato');

// Translation helper — falls back gracefully if TranslationManager isn't loaded
function t(key, params = {}) {
    if (typeof TranslationManager !== 'undefined') return TranslationManager.t(key, params);
    return key;
}

let roomCode = null;
let myId = null;
let isHost = false;
let currentWordLength = 5;
let currentLanguage = 'it';
let myNickname = null;
let revealedLetters = {};
let guessedLetters = [];

// Audio elements
const audioWin = document.getElementById('audio-win');
const audioMyTurn = document.getElementById('audio-myturn');
const audioTick = document.getElementById('audio-tick');

// Screen elements
const lobbyScreen = document.getElementById('lobby-screen');
const waitingScreen = document.getElementById('waiting-screen');
const gameScreen = document.getElementById('game-screen');
const endModal = document.getElementById('end-modal');

// ======================
// LOBBY FUNCTIONS
// ======================

function createRoom() {
    const nickname = document.getElementById('nickname').value.trim();
    myNickname = nickname;
    if (!nickname) {
        document.getElementById('create-error').textContent = t('imp_error_nickname');
        return;
    }

    const wordLength = parseInt(document.querySelector('input[name="wordLength"]:checked').value);
    const language = document.querySelector('input[name="language"]:checked').value;
    currentWordLength = wordLength;
    currentLanguage = language;

    socket.emit('createRoom', { nickname, wordLength, language });
}

function joinRoom() {
    const nickname = document.getElementById('nickname').value.trim();
    myNickname = nickname;
    const code = document.getElementById('room-code-input').value.trim().toUpperCase();

    if (!nickname) {
        document.getElementById('join-error').textContent = t('imp_error_nickname');
        return;
    }

    if (!code) {
        document.getElementById('join-error').textContent = t('imp_error_code');
        return;
    }

    socket.emit('joinRoom', { roomCode: code, nickname });
}

function startGame() {
    socket.emit('startGame');
}

// ======================
// SOCKET EVENTS
// ======================

socket.on('connect', () => {
    myId = socket.id;
    console.log('[IMPICCATO] Connected:', myId);

    // Auto-reconnect if we drop and reconnect while window is open
    if (roomCode && myNickname) {
        console.log(`[IMPICCATO] Attempting to auto-reconnect to ${roomCode} as ${myNickname}`);
        socket.emit('joinRoom', { roomCode: roomCode, nickname: myNickname });
    }
});

socket.on('roomCreated', ({ roomCode: code, wordLength }) => {
    roomCode = code;
    myId = socket.id;
    isHost = true;
    currentWordLength = wordLength;

    document.getElementById('display-room-code').textContent = code;
    document.getElementById('start-btn').style.display = 'block';
    document.getElementById('start-btn').textContent = t('imp_btn_start');

    switchScreen(waitingScreen);
});

socket.on('roomJoined', () => {
    // Will be followed by playerJoined event
});

socket.on('playerJoined', ({ players, roomCode: code }) => {
    if (code) roomCode = code;
    myId = socket.id;

    updatePlayersList(players);

    if (!isHost) {
        switchScreen(waitingScreen);
    }
});

socket.on('gameStarted', ({ wordLength, language, players }) => {
    currentWordLength = wordLength;
    currentLanguage = language || 'it';
    revealedLetters = {};
    guessedLetters = [];

    // Ensure modal is closed when new game starts
    if (endModal) endModal.classList.remove('active');

    initializeGame(wordLength, players);
    switchScreen(gameScreen);
});

socket.on('turnUpdate', ({ playerId, timeLeft }) => {
    updateTurnIndicator(playerId);
    updateTimer(timeLeft);

    if (playerId === socket.id) {
        playSound(audioMyTurn);
    }
});

socket.on('timerTick', ({ timeLeft }) => {
    updateTimer(timeLeft);

    // Play tick sound in last 5 seconds
    if (timeLeft <= 5 && timeLeft > 0) {
        playSound(audioTick);
    }
});

socket.on('letterResult', ({ success, letter, positions, revealedLetters: revealed, message, private: isPrivate, players }) => {
    if (success) {
        // Correct letter - update grid
        revealedLetters = revealed;
        updateWordGrid(positions, letter);
        markKeyAsUsed(letter, 'correct');
        guessedLetters.push(letter);

        // Show points feedback to the player who guessed correctly
        if (letter) {
            const count = positions.length;
            const earned = count * 10;
            const msg = count > 1
                ? t('imp_points_multiple', { pts: earned, letter, count })
                : t('imp_points_single', { letter });
            showTemporaryMessage(msg, 'success');
        }

        // Refresh score sidebar for all players
        if (players) updatePlayersStatus(players);
    } else {
        // Incorrect letter - show private message
        if (isPrivate) {
            showTemporaryMessage(message || t('imp_letter_absent'), 'error');
            markKeyAsUsed(letter, 'incorrect');
            guessedLetters.push(letter);
        }
    }
});

socket.on('opponentGuessed', ({ playerId, wasCorrect }) => {
    // Just visual feedback that opponent guessed (don't reveal letter)
    console.log(`Player ${playerId} guessed. Correct: ${wasCorrect}`);
});

socket.on('roundEnded', ({ winnerId, winnerNickname, secretWord, winnerScore, players }) => {
    showWinModal(winnerNickname, secretWord, winnerId === socket.id, winnerScore);
    updatePlayersStatus(players);
    renderLeaderboard(players);

    if (winnerId === socket.id) {
        playSound(audioWin);
    }
});

socket.on('newHost', ({ hostId }) => {
    isHost = (hostId === socket.id);
    if (isHost) {
        document.getElementById('host-options').style.display = 'block';
        document.getElementById('modal-waiting-msg').style.display = 'none';
    }
});

socket.on('playerLeft', ({ playerId, players, secretWord }) => {
    updatePlayersList(players);
    updatePlayersStatus(players);

    // If game started and only 1 player remains (me), show disconnect victory
    // Check if game screen is active
    if (document.getElementById('game-screen').classList.contains('active') && players.length === 1) {
        // I am the winner by default
        showWinModal(secretWord || "???", "VITTORIA A TAVOLINO");
        // Customize modal message
        const modalTitle = document.getElementById('modal-title');
        const modalSubtitle = document.getElementById('modal-subtitle');
        const modalWord = document.getElementById('modal-word');

        if (modalTitle) modalTitle.textContent = t('imp_walkover_title');
        if (modalSubtitle) modalSubtitle.innerHTML = t('imp_walkover_subtitle');
        if (modalWord && secretWord) modalWord.textContent = secretWord;

        // Update styling to red/warning if needed, or keep win style
    } else if (document.getElementById('game-screen').classList.contains('active')) {
        showTemporaryMessage(t('imp_player_left'), 'error');
    }
});

socket.on('playerReconnected', ({ oldId, newId, nickname, players }) => {
    console.log(`[IMPICCATO] ${nickname} reconnected.`);
    showTemporaryMessage(t('imp_player_reconnected', { name: nickname }), 'success');

    if (document.getElementById('game-screen').classList.contains('active')) {
        updatePlayersStatus(players);
    } else {
        updatePlayersList(players);
    }
});

socket.on('playerDisconnected', ({ playerId, nickname }) => {
    showTemporaryMessage(t('imp_player_disconnected', { name: nickname }), 'error');
});

socket.on('reconnectSuccess', ({ roomCode: code, config, isHost: wasHost, gameState, players }) => {
    roomCode = code;
    isHost = wasHost;
    currentWordLength = config.wordLength;
    currentLanguage = config.language || 'it';

    if (gameState.status === 'lobby') {
        updatePlayersList(players);
        document.getElementById('display-room-code').textContent = code;
        document.getElementById('start-btn').style.display = isHost ? 'block' : 'none';
        document.getElementById('start-btn').textContent = t('imp_btn_start');
        switchScreen(waitingScreen);
    } else if (gameState.status === 'playing') {
        const secretWord = gameState.secretWord;
        revealedLetters = gameState.revealedLetters || {};
        guessedLetters = gameState.guessedLetters || [];

        if (endModal) endModal.classList.remove('active');

        initializeGame(currentWordLength, players);

        // Restore grid
        Object.keys(revealedLetters).forEach(pos => {
            updateWordGrid([parseInt(pos)], revealedLetters[pos]);
        });

        // Restore keyboard
        guessedLetters.forEach(letter => {
            // Check if it was correct by looking in revealedLetters
            const isCorrect = Object.values(revealedLetters).includes(letter);
            markKeyAsUsed(letter, isCorrect ? 'correct' : 'incorrect');
        });

        switchScreen(gameScreen);

        // Restore turn info
        if (gameState.currentPlayerId) {
            updateTurnIndicator(gameState.currentPlayerId);
            updateTimer(gameState.timeLeft || 30);
        }
    } else if (gameState.status === 'ended') {
        renderLeaderboard(players);
        switchScreen(waitingScreen);
        updatePlayersList(players);
    }
});

socket.on('error', (message) => {
    alert(message);
});

// ======================
// GAME FUNCTIONS
// ======================

function initializeGame(wordLength, players) {
    // Create word grid
    const wordGrid = document.getElementById('word-grid');
    wordGrid.innerHTML = '';
    // Set CSS variable so mobile scaling calc() knows how many letters to fit
    wordGrid.style.setProperty('--word-len', wordLength);

    for (let i = 0; i < wordLength; i++) {
        const box = document.createElement('div');
        box.className = 'letter-box empty';
        box.dataset.index = i;
        wordGrid.appendChild(box);
    }

    // Create keyboard
    const keyboard = document.getElementById('keyboard');
    keyboard.innerHTML = '';

    // Use full A-Z regardless of dictionary language so all keys (J, K, W, X, Y) are always available
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

    letters.forEach(letter => {
        const key = document.createElement('div');
        key.className = 'key';
        key.textContent = letter;
        key.dataset.letter = letter;
        key.addEventListener('click', () => submitLetter(letter));
        keyboard.appendChild(key);
    });

    // Update players status
    updatePlayersStatus(players);
}

function submitLetter(letter) {
    const key = document.querySelector(`.key[data-letter="${letter}"]`);

    // Check if already guessed
    if (guessedLetters.includes(letter) || key.classList.contains('disabled')) {
        return;
    }

    socket.emit('submitLetter', letter);
}

function updateWordGrid(positions, letter) {
    positions.forEach(pos => {
        const box = document.querySelector(`.letter-box[data-index="${pos}"]`);
        if (box) {
            box.textContent = letter;
            box.classList.remove('empty');
            box.classList.add('revealed');
        }
    });
}

function markKeyAsUsed(letter, status) {
    const key = document.querySelector(`.key[data-letter="${letter}"]`);
    if (key) {
        key.classList.add('disabled', status);
    }
}

function updateTurnIndicator(playerId) {
    const indicator = document.getElementById('turn-indicator');

    if (playerId === socket.id) {
        indicator.textContent = t('imp_your_turn');
        indicator.classList.add('your-turn');
    } else {
        indicator.textContent = t('imp_opponent_turn');
        indicator.classList.remove('your-turn');
    }
}

function updateTimer(seconds) {
    const timer = document.getElementById('timer');
    timer.textContent = seconds;

    if (seconds <= 5) {
        timer.classList.add('warning');
    } else {
        timer.classList.remove('warning');
    }
}

function updatePlayersStatus(players) {
    const playersStatus = document.getElementById('players-status');
    playersStatus.innerHTML = '';

    players.forEach(player => {
        const item = document.createElement('div');
        item.className = 'player-status-item';
        item.innerHTML = `
            <span class="player-name">${player.nickname}${player.id === socket.id ? ' ' + t('imp_you_label') : ''}</span>
            <span class="player-score">🏆 ${player.score || 0}</span>
        `;
        playersStatus.appendChild(item);
    });
}

function updatePlayersList(players) {
    const playersList = document.getElementById('players-list');
    playersList.innerHTML = `<h3>${t('imp_players_label')}</h3>`;

    players.forEach(player => {
        const item = document.createElement('div');
        item.className = 'player-item';
        if (player.id === myId && isHost) {
            item.classList.add('host');
        }
        item.textContent = player.nickname;
        playersList.appendChild(item);
    });
}

function showWinModal(winnerNickname, secretWord, isWinner, winnerScore) {
    document.getElementById('modal-winner').textContent = winnerNickname;
    document.getElementById('modal-word').textContent = secretWord;

    // Show points earned
    const scoreEl = document.getElementById('modal-score');
    if (scoreEl) {
        if (winnerScore !== undefined) {
            scoreEl.textContent = isWinner
                ? t('imp_score_winner', { score: winnerScore })
                : t('imp_score_loser', { name: winnerNickname, score: winnerScore });
            scoreEl.style.display = 'block';
        } else {
            scoreEl.style.display = 'none';
        }
    }

    if (isHost) {
        document.getElementById('host-options').style.display = 'block';
        document.getElementById('modal-waiting-msg').style.display = 'none';
    } else {
        document.getElementById('host-options').style.display = 'none';
        document.getElementById('modal-waiting-msg').style.display = 'block';
    }

    endModal.classList.add('active');
}

function renderLeaderboard(players) {
    const sorted = [...players].sort((a, b) => b.score - a.score);
    const body = sorted.map((p, i) =>
        `<tr>
            <td>#${i + 1}</td>
            <td>${p.id === socket.id ? '⭐ ' : ''}${p.nickname}</td>
            <td>${p.score} pt</td>
        </tr>`
    ).join('');

    let lb = document.getElementById('leaderboard');
    if (!lb) {
        lb = document.createElement('div');
        lb.id = 'leaderboard';
        // Insert before modal-controls
        const controls = document.getElementById('modal-controls');
        if (controls) controls.parentNode.insertBefore(lb, controls);
    }
    lb.innerHTML =
        `<table>
            <thead><tr><th>${t('imp_table_rank')}</th><th>${t('imp_table_player')}</th><th>${t('imp_table_points')}</th></tr></thead>
            <tbody>${body}</tbody>
        </table>`;
}

function nextRound() {
    endModal.classList.remove('active');

    let configUpdate = {};
    if (isHost) {
        const selectedLength = parseInt(document.getElementById('next-length-modal').value);
        const selectedLanguage = document.getElementById('next-language-modal').value;
        configUpdate.wordLength = selectedLength;
        configUpdate.language = selectedLanguage;
        currentWordLength = selectedLength;
        currentLanguage = selectedLanguage;
    }

    socket.emit('nextRound', configUpdate);
}

// ======================
// UTILITY FUNCTIONS
// ======================

function switchScreen(targetScreen) {
    document.querySelectorAll('.screen').forEach(screen => screen.classList.remove('active'));
    targetScreen.classList.add('active');
}

function showTemporaryMessage(message, type = 'info') {
    const existingMsg = document.querySelector('.temp-message');
    if (existingMsg) existingMsg.remove();

    const msgDiv = document.createElement('div');
    msgDiv.className = `temp-message ${type}`;
    msgDiv.textContent = message;
    msgDiv.style.cssText = `
        position: fixed;
        top: 20px;
        left: 50%;
        transform: translateX(-50%);
        background: ${type === 'error' ? '#ff4444' : type === 'success' ? '#00ff88' : '#00d4ff'};
        color: #1a1a2e;
        padding: 15px 30px;
        border-radius: 10px;
        font-weight: bold;
        z-index: 2000;
        animation: slideDown 0.3s ease-out;
    `;

    document.body.appendChild(msgDiv);

    setTimeout(() => {
        msgDiv.style.animation = 'slideUp 0.3s ease-out';
        setTimeout(() => msgDiv.remove(), 300);
    }, 2000);
}

function playSound(audio) {
    if (audio) {
        audio.currentTime = 0;
        audio.play().catch(e => console.log('Audio play failed:', e));
    }
}

// Add CSS for message animations
const style = document.createElement('style');
style.textContent = `
    @keyframes slideDown {
        from {
            transform: translateX(-50%) translateY(-100%);
            opacity: 0;
        }
        to {
            transform: translateX(-50%) translateY(0);
            opacity: 1;
        }
    }
    @keyframes slideUp {
        from {
            transform: translateX(-50%) translateY(0);
            opacity: 1;
        }
        to {
            transform: translateX(-50%) translateY(-100%);
            opacity: 0;
        }
    }
`;
document.head.appendChild(style);

// Physical keyboard support
document.addEventListener('keydown', (e) => {
    if (gameScreen.classList.contains('active')) {
        const letter = e.key.toUpperCase();
        if (/^[A-Z]$/.test(letter)) {
            submitLetter(letter);
        }
    }
});

// Home button in game screen uses translated confirm
const btnHomeGame = document.getElementById('btn-home-game');
if (btnHomeGame) {
    btnHomeGame.addEventListener('click', () => {
        if (confirm(t('imp_confirm_home'))) location.href = '../../index.html';
    });
}
