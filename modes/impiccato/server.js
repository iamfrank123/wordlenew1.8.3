const { getRandomWord } = require('./words');

// Rooms storage
const rooms = {};

// Generate unique room code
function generateRoomCode() {
    let code;
    do {
        code = Math.random().toString(36).substring(2, 6).toUpperCase();
    } while (rooms[code]);
    return code;
}

// Select secret word based on room configuration
function selectSecretWord(wordLength, language) {
    const word = getRandomWord(wordLength, language || 'it');
    console.log(`[IMPICCATO] Selected word (length ${wordLength}, lang ${language || 'it'}): ${word}`);
    return word;
}


// Calculate score based on word length and how many unique letters were already
// revealed on the board BEFORE the winning guess.
// More letters on board = fewer points. Minimum 5 points always awarded.
// Examples for 8-letter word:
//   0 revealed -> 100 pt, 1 revealed -> 90 pt, 2 -> 80 pt ... 9+ -> 5 pt (min)
function calculateScore(wordLength, revealedCountBeforeWin) {
    const baseScores = { 5: 50, 6: 60, 7: 70, 8: 100 };
    const decrements = { 5: 10, 6: 10, 7: 10, 8: 10 };
    const base = baseScores[wordLength] || (wordLength * 10);
    const decrement = decrements[wordLength] || 10;
    return Math.max(base - revealedCountBeforeWin * decrement, 5);
}

function initImpiccato(ioMain) {
    const io = ioMain.of('/impiccato');

    console.log("[IMPICCATO] Module initialized on namespace /impiccato");

    io.on('connection', (socket) => {
        console.log(`[IMPICCATO] New connection: ${socket.id}`);

        // Create Room
        socket.on('createRoom', ({ nickname, wordLength, language }) => {
            const roomCode = generateRoomCode();

            rooms[roomCode] = {
                code: roomCode,
                host: socket.id,
                players: [{
                    id: socket.id,
                    nickname: nickname || 'Host',
                    score: 0
                }],
                config: {
                    wordLength: wordLength || 5,
                    language: language || 'it'
                },
                gameState: {
                    status: 'lobby', // lobby, playing, ended
                    secretWord: null,
                    revealedLetters: {}, // { position: letter }
                    guessedLetters: [], // letters that have been guessed
                    turnIndex: 0,
                    currentPlayerId: null,
                    timer: null,
                    timeLeft: 30,
                    roundId: 0 // Incremented each round to invalidate stale timers
                }
            };

            socket.join(roomCode);
            socket.roomId = roomCode;

            socket.emit('roomCreated', { roomCode, wordLength });
            console.log(`[IMPICCATO] Room created: ${roomCode} by ${nickname}`);
        });

        // Join Room
        socket.on('joinRoom', ({ roomCode, nickname }) => {
            const room = rooms[roomCode];
            if (!room) {
                return socket.emit('error', 'Stanza non trovata');
            }

            const nickLower = (nickname || '').toLowerCase();
            const existingPlayer = room.players.find(p => p.nickname.toLowerCase() === nickLower);

            if (existingPlayer) {
                if (existingPlayer.disconnected) {
                    clearTimeout(existingPlayer.disconnectTimeout);
                    existingPlayer.disconnected = false;

                    const oldId = existingPlayer.id;
                    existingPlayer.id = socket.id;

                    if (room.host === oldId) {
                        room.host = socket.id;
                    }

                    if (room.gameState.currentPlayerId === oldId) {
                        room.gameState.currentPlayerId = socket.id;
                    }

                    socket.join(roomCode);
                    socket.roomId = roomCode;

                    console.log(`[IMPICCATO] ${nickname} reconnected to ${roomCode}`);

                    io.to(roomCode).emit('playerReconnected', {
                        oldId,
                        newId: socket.id,
                        nickname: existingPlayer.nickname,
                        players: room.players.map(p => ({ id: p.id, nickname: p.nickname, score: p.score, disconnected: p.disconnected }))
                    });

                    socket.emit('reconnectSuccess', {
                        roomCode,
                        config: room.config,
                        isHost: room.host === socket.id,
                        gameState: { ...room.gameState, timer: null },
                        players: room.players.map(p => ({ id: p.id, nickname: p.nickname, score: p.score, disconnected: p.disconnected }))
                    });
                    return;
                } else {
                    return socket.emit('error', 'Il nickname è già in uso in questa stanza.');
                }
            }

            const newPlayer = {
                id: socket.id,
                nickname: nickname || `Player ${room.players.length + 1}`,
                score: 0,
                disconnected: false
            };

            room.players.push(newPlayer);
            socket.join(roomCode);
            socket.roomId = roomCode;

            console.log(`[IMPICCATO] ${nickname} joined ${roomCode}`);

            if (room.gameState.status === 'playing') {
                socket.emit('reconnectSuccess', {
                    roomCode,
                    config: room.config,
                    isHost: false,
                    gameState: { ...room.gameState, timer: null },
                    players: room.players.map(p => ({ id: p.id, nickname: p.nickname, score: p.score, disconnected: p.disconnected }))
                });
            } else {
                socket.emit('playerJoined', {
                    roomCode: roomCode,
                    players: room.players.map(p => ({ id: p.id, nickname: p.nickname, score: p.score, disconnected: p.disconnected }))
                });
            }

            socket.to(roomCode).emit('playerJoined', {
                players: room.players.map(p => ({ id: p.id, nickname: p.nickname, score: p.score, disconnected: p.disconnected }))
            });
        });

        // Start Game
        socket.on('startGame', () => {
            const roomCode = socket.roomId;
            const room = rooms[roomCode];

            if (!room || room.host !== socket.id) return;

            startRound(roomCode);
        });

        function startRound(roomCode) {
            const room = rooms[roomCode];
            const secretWord = selectSecretWord(room.config.wordLength, room.config.language);

            if (!secretWord) {
                io.to(roomCode).emit('error', 'Impossibile trovare una parola');
                return;
            }

            // Clean up existing timer
            if (room.gameState.timer) {
                clearInterval(room.gameState.timer);
                room.gameState.timer = null;
            }

            room.gameState.status = 'playing';
            room.gameState.secretWord = secretWord;
            room.gameState.revealedLetters = {};
            room.gameState.guessedLetters = [];
            room.gameState.roundId = (room.gameState.roundId || 0) + 1; // Invalidate stale timers
            // Only pick from connected (non-disconnected) players
            const activePlayers = room.players
                .map((p, i) => ({ ...p, index: i }))
                .filter(p => !p.disconnected);
            const pick = activePlayers[Math.floor(Math.random() * activePlayers.length)];
            room.gameState.turnIndex = pick.index;
            room.gameState.currentPlayerId = pick.id;
            console.log(`[IMPICCATO] Round ${room.gameState.roundId} started. First turn: ${pick.nickname}`);
            room.gameState.timeLeft = 30;

            io.to(roomCode).emit('gameStarted', {
                wordLength: room.config.wordLength,
                language: room.config.language || 'it',
                players: room.players.map(p => ({ id: p.id, nickname: p.nickname, score: p.score }))
            });

            console.log(`[IMPICCATO] Game started in ${roomCode}. Word: ${secretWord}`);

            notifyTurn(room);
        }

        function notifyTurn(room) {
            if (!room || !room.players || room.players.length === 0) {
                console.log(`[IMPICCATO] Cannot notify turn - invalid room state`);
                return;
            }

            const currentPlayerId = room.gameState.currentPlayerId;
            if (!currentPlayerId) {
                console.log(`[IMPICCATO] Cannot notify turn - no current player ID`);
                return;
            }

            io.to(room.code).emit('turnUpdate', {
                playerId: currentPlayerId,
                timeLeft: 30
            });

            // Clean up existing timer
            if (room.gameState.timer) {
                clearInterval(room.gameState.timer);
                room.gameState.timer = null;
            }

            // Start timer — capture roundId and use local timerId to prevent
            // stale callbacks from interfering with future rounds
            let seconds = 30;
            const roomCode = room.code;
            const activeRoundId = room.gameState.roundId;
            const timerId = setInterval(() => {
                // Guard: if room was deleted, stop
                if (!rooms[roomCode]) {
                    clearInterval(timerId);
                    console.log(`[IMPICCATO] Timer stopped - room ${roomCode} no longer exists`);
                    return;
                }

                // Guard: if a new round started or this timer was replaced, stop silently
                const currentRoom = rooms[roomCode];
                if (currentRoom.gameState.roundId !== activeRoundId || currentRoom.gameState.timer !== timerId) {
                    clearInterval(timerId);
                    return;
                }

                seconds--;
                currentRoom.gameState.timeLeft = seconds;

                // Send timer update every second
                io.to(roomCode).emit('timerTick', { timeLeft: seconds });

                if (seconds <= 0) {
                    clearInterval(timerId);
                    currentRoom.gameState.timer = null;
                    console.log(`[IMPICCATO] Timer expired in ${roomCode} (round ${activeRoundId}), passing turn`);
                    handlePassTurn(currentRoom);
                }
            }, 1000);
            room.gameState.timer = timerId;
        }

        function handlePassTurn(room) {
            if (!room || !room.gameState) {
                console.log(`[IMPICCATO] Cannot pass turn - invalid room`);
                return;
            }

            // Clean up timer
            if (room.gameState.timer) {
                clearInterval(room.gameState.timer);
                room.gameState.timer = null;
            }

            if (room.gameState.status !== 'playing') {
                console.log(`[IMPICCATO] Cannot pass turn - game status is ${room.gameState.status}`);
                return;
            }

            if (!room.players || room.players.length === 0) {
                console.log(`[IMPICCATO] Cannot pass turn - no players in room`);
                return;
            }

            // Move to next connected player (skip disconnected)
            const totalPlayers = room.players.length;
            let attempts = 0;
            do {
                room.gameState.turnIndex = (room.gameState.turnIndex + 1) % totalPlayers;
                attempts++;
            } while (room.players[room.gameState.turnIndex].disconnected && attempts < totalPlayers);

            if (room.players[room.gameState.turnIndex].disconnected) {
                console.log(`[IMPICCATO] All players disconnected in ${room.code}, cannot pass turn`);
                return;
            }

            room.gameState.currentPlayerId = room.players[room.gameState.turnIndex].id;

            console.log(`[IMPICCATO] Turn passed to player ${room.gameState.currentPlayerId}`);
            notifyTurn(room);
        }

        // Submit Letter
        socket.on('submitLetter', (letter) => {
            const roomCode = socket.roomId;
            const room = rooms[roomCode];

            if (!room || room.gameState.status !== 'playing') return;

            // Validate turn
            if (room.gameState.currentPlayerId !== socket.id) {
                return socket.emit('error', 'Non è il tuo turno!');
            }

            const upperLetter = letter.toUpperCase();

            // Check if letter was already correctly guessed (revealed)
            const isRevealed = Object.values(room.gameState.revealedLetters).includes(upperLetter);
            if (isRevealed) {
                return socket.emit('letterResult', {
                    success: false,
                    message: 'Lettera già trovata!',
                    private: true
                });
            }

            // Note: We allow guessing a letter that was already attempted but wrong.
            // This makes the game harder as players can waste a turn on a known wrong letter
            // if they didn't pay attention (or if it was guessed by another player hiddenly).

            // Add to guessed letters if not present (for tracking purposes)
            if (!room.gameState.guessedLetters.includes(upperLetter)) {
                room.gameState.guessedLetters.push(upperLetter);
            }

            // Check if letter is in the word
            const secretWord = room.gameState.secretWord;
            const positions = [];

            for (let i = 0; i < secretWord.length; i++) {
                if (secretWord[i] === upperLetter) {
                    positions.push(i);
                    room.gameState.revealedLetters[i] = upperLetter;
                }
            }

            if (positions.length > 0) {
                // Letter is CORRECT
                console.log(`[IMPICCATO] Correct letter ${upperLetter} at positions ${positions}`);

                // Award +10 points PER OCCURRENCE of the letter (doubles = 20, triples = 30, etc.)
                const guesser = room.players.find(p => p.id === socket.id);
                const pointsForLetter = positions.length * 10;
                if (guesser) guesser.score += pointsForLetter;
                console.log(`[IMPICCATO] +${pointsForLetter} pts to ${guesser ? guesser.nickname : socket.id} for letter ${upperLetter} x${positions.length}`);

                // Broadcast to all players (include updated players for score sidebar)
                io.to(roomCode).emit('letterResult', {
                    success: true,
                    letter: upperLetter,
                    positions: positions,
                    revealedLetters: room.gameState.revealedLetters,
                    players: room.players.map(p => ({ id: p.id, nickname: p.nickname, score: p.score }))
                });

                // Check win condition
                if (Object.keys(room.gameState.revealedLetters).length === secretWord.length) {
                    handleWin(room, socket.id);
                } else {
                    // Turn stays with current player - just restart timer
                    if (room.gameState.timer) {
                        clearInterval(room.gameState.timer);
                        room.gameState.timer = null;
                    }
                    notifyTurn(room);
                }
            } else {
                // Letter is INCORRECT
                console.log(`[IMPICCATO] Incorrect letter ${upperLetter}`);

                // Private message to player
                socket.emit('letterResult', {
                    success: false,
                    letter: upperLetter,
                    message: 'Lettera assente nella parola',
                    private: true
                });

                // Broadcast generic message to others (they don't see which letter)
                socket.to(roomCode).emit('opponentGuessed', {
                    playerId: socket.id,
                    wasCorrect: false
                });

                // Pass turn
                handlePassTurn(room);
            }
        });

        function handleWin(room, winnerId) {
            // Clean up timer
            if (room.gameState.timer) {
                clearInterval(room.gameState.timer);
                room.gameState.timer = null;
                console.log(`[IMPICCATO] Timer cleaned on win in room ${room.code}`);
            }

            room.gameState.status = 'ended';

            const winner = room.players.find(p => p.id === winnerId);

            // Count unique letters already revealed BEFORE the winning letter
            // (revealedLetters at this point already includes the winning letter,
            //  so we subtract the letters of the winning guess from the count)
            const totalRevealed = Object.keys(room.gameState.revealedLetters).length;
            const wordLength = room.config.wordLength;
            // Unique distinct letters revealed before winning move:
            // we count how many distinct letter VALUES were on the board before this turn.
            // Simpler approach: count revealed positions before the final word completed.
            // Since revealedLetters is now complete, we use the letters guessed correctly
            // before this round's last guess = totalRevealed - (positions of last letter guessed)
            // Best proxy: count distinct correct letters guessed, minus 1 (the winning letter).
            const distinctCorrectLetters = new Set(Object.values(room.gameState.revealedLetters)).size;
            const revealedBeforeWin = Math.max(distinctCorrectLetters - 1, 0);

            const pointsEarned = calculateScore(wordLength, revealedBeforeWin) + 50;
            if (winner) winner.score += pointsEarned;

            io.to(room.code).emit('roundEnded', {
                winnerId,
                winnerNickname: winner ? winner.nickname : 'Unknown',
                winnerScore: pointsEarned,
                secretWord: room.gameState.secretWord,
                players: room.players.map(p => ({ id: p.id, nickname: p.nickname, score: p.score }))
            });

            console.log(`[IMPICCATO] Round ended in ${room.code}. Winner: ${winnerId}, Points: ${pointsEarned}`);
        }

        // Next Round / Rematch
        socket.on('nextRound', (configUpdate) => {
            const roomCode = socket.roomId;
            const room = rooms[roomCode];

            if (!room || room.host !== socket.id) return;

            // Allow host to update word length and language
            if (configUpdate && configUpdate.wordLength) {
                room.config.wordLength = configUpdate.wordLength;
            }
            if (configUpdate && configUpdate.language) {
                room.config.language = configUpdate.language;
            }

            startRound(roomCode);
        });

        // Disconnect
        socket.on('disconnect', () => {
            console.log(`[IMPICCATO] Disconnect: ${socket.id}`);

            if (socket.roomId && rooms[socket.roomId]) {
                const room = rooms[socket.roomId];
                const player = room.players.find(p => p.id === socket.id);

                if (player) {
                    player.disconnected = true;
                    player.disconnectTimeout = setTimeout(() => {
                        if (rooms[socket.roomId]) {
                            handleLeave(socket.id, socket.roomId);
                        }
                    }, 60000); // 60s

                    io.to(socket.roomId).emit('playerDisconnected', {
                        playerId: socket.id,
                        nickname: player.nickname
                    });
                }
            }
        });

        // Manual Leave
        socket.on('leaveRoom', () => {
            if (socket.roomId) {
                handleLeave(socket.id, socket.roomId);
                socket.roomId = null;
            }
        });

        function handleLeave(playerId, roomCode) {
            if (!roomCode || !rooms[roomCode]) return;
            const room = rooms[roomCode];

            // Clean up timer if current player disconnected/left AND they are actually being removed
            if (room.gameState && room.gameState.currentPlayerId === playerId) {
                if (room.gameState.timer) {
                    clearInterval(room.gameState.timer);
                    room.gameState.timer = null;
                }
            }

            room.players = room.players.filter(p => p.id !== playerId);

            // Recalculate turnIndex to match currentPlayerId's new position in the array
            if (room.gameState && room.gameState.currentPlayerId) {
                const newIdx = room.players.findIndex(p => p.id === room.gameState.currentPlayerId);
                if (newIdx !== -1) {
                    room.gameState.turnIndex = newIdx;
                }
            }
            io.to(room.code).emit('playerLeft', {
                playerId: playerId,
                players: room.players.map(p => ({ id: p.id, nickname: p.nickname, score: p.score, disconnected: p.disconnected })),
                secretWord: room.gameState ? room.gameState.secretWord : null
            });

            if (room.players.length === 0) {
                if (room.gameState && room.gameState.timer) {
                    clearInterval(room.gameState.timer);
                    room.gameState.timer = null;
                }
                delete rooms[roomCode];
                console.log(`[IMPICCATO] Room ${roomCode} deleted - no players left`);
            } else if (playerId === room.host) {
                room.host = room.players[0].id;
                io.to(room.code).emit('newHost', { hostId: room.host });

                if (room.gameState && room.gameState.status === 'playing' && room.gameState.currentPlayerId === playerId) {
                    console.log(`[IMPICCATO] Passing turn due to disconnect/leave`);
                    handlePassTurn(room);
                }
            } else if (room.gameState && room.gameState.status === 'playing' && room.gameState.currentPlayerId === playerId) {
                // Pass turn if it was player's turn but they are not the host
                console.log(`[IMPICCATO] Passing turn due to disconnect/leave`);
                handlePassTurn(room);
            }
        }
    });
}

module.exports = initImpiccato;
