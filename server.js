
const express = require("express");
const path = require("path");
const fs = require("fs");
const mysql = require("mysql2");
const bcrypt = require("bcryptjs");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(__dirname));

const requiredEnv = [
    "DB_HOST",
    "DB_USER",
    "DB_PASSWORD",
    "DB_NAME",
    "DB_PORT",
    "DB_SSL_CA"
];

const missingEnv = requiredEnv.filter(function(key) {
    return !process.env[key];
});

let db = null;
let dbReady = false;

if (missingEnv.length > 0) {
    console.error(
        "Missing database environment variables:",
        missingEnv.join(", ")
    );
} else {
    db = mysql.createPool({
        host: process.env.DB_HOST,
        port: Number(process.env.DB_PORT),
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
        ssl: {
            ca: fs.readFileSync(
                path.resolve(__dirname, process.env.DB_SSL_CA),
                "utf8"
            ),
            rejectUnauthorized: true
        },
        waitForConnections: true,
        connectionLimit: 10,
        queueLimit: 0,
        connectTimeout: 20000,
        enableKeepAlive: true
    });

    db.getConnection(function(error, connection) {
        if (error) {
            console.error(
                "MySQL connection failed:",
                error.code || "",
                error.message
            );
            return;
        }

        dbReady = true;

        console.log("MySQL connected successfully!");

        connection.release();
    });
}

function queryDatabase(sql, values, callback) {
    if (!db) {
        const error = new Error(
            "Database environment variables are missing"
        );

        error.code = "DB_CONFIG_MISSING";

        callback(error);
        return;
    }

    db.query(sql, values, function(error, results) {
        if (error) {
            console.error(
                "Database query failed:",
                error.code || "",
                error.message
            );
        }

        callback(error, results);
    });
}

function databaseError(res, error, message) {
    if (error.code === "DB_CONFIG_MISSING") {
        return res.status(503).json({
            message: "Database is not configured"
        });
    }

    return res.status(500).json({
        message: message
    });
}

app.get("/", function(req, res) {
    res.sendFile(path.join(__dirname, "index.html"));
});

// GET QUESTIONS BY CATEGORY AND OPTIONAL DIFFICULTY

app.get(
    [
        "/api/questions/:category",
        "/api/questions/:category/:difficulty"
    ],
    function(req, res) {
        const category = req.params.category;
        const difficulty = req.params.difficulty;

        const allowedCategories = [
            "math",
            "programming",
            "ds",
            "gk"
        ];

        const allowedDifficulties = [
            "Basic",
            "Medium",
            "Advanced"
        ];

        if (!allowedCategories.includes(category)) {
            return res.status(400).json({
                message: "Invalid category"
            });
        }

        if (
            difficulty &&
            !allowedDifficulties.includes(difficulty)
        ) {
            return res.status(400).json({
                message: "Invalid difficulty"
            });
        }

        let sql = `
            SELECT
                question,
                option1,
                option2,
                option3,
                option4,
                answer,
                difficulty
            FROM questions
            WHERE category = ?
        `;

        const params = [category];

        if (difficulty) {
            sql += " AND difficulty = ?";
            params.push(difficulty);
        }

        queryDatabase(sql, params, function(error, rows) {
            if (error) {
                return databaseError(
                    res,
                    error,
                    "Unable to load questions"
                );
            }

            const questions = rows.map(function(row) {
                return {
                    question: row.question,
                    options: [
                        row.option1,
                        row.option2,
                        row.option3,
                        row.option4
                    ],
                    answer: row.answer,
                    difficulty: row.difficulty
                };
            });

            res.json(questions);
        });
    }
);

// USER SIGNUP

app.post("/api/signup", async function(req, res) {
    const name = req.body.name;
    const email = req.body.email;
    const password = req.body.password;

    if (!name || !email || !password) {
        return res.status(400).json({
            message: "All fields are required"
        });
    }

    try {
        const hashedPassword = await bcrypt.hash(password, 10);

        const sql = `
            INSERT INTO users (name, email, password)
            VALUES (?, ?, ?)
        `;

        queryDatabase(
            sql,
            [name, email, hashedPassword],
            function(error) {
                if (error) {
                    if (error.code === "ER_DUP_ENTRY") {
                        return res.status(400).json({
                            message: "Email already registered"
                        });
                    }

                    return databaseError(
                        res,
                        error,
                        "Database error"
                    );
                }

                res.json({
                    message: "Signup successful"
                });
            }
        );
    } catch (error) {
        console.error("Signup error:", error.message);

        res.status(500).json({
            message: "Server error"
        });
    }
});

// USER LOGIN

app.post("/api/login", function(req, res) {
    const email = req.body.email;
    const password = req.body.password;

    if (!email || !password) {
        return res.status(400).json({
            message: "Email and password are required"
        });
    }

    const sql = `
        SELECT id, name, email, password
        FROM users
        WHERE email = ?
    `;

    queryDatabase(sql, [email], async function(error, rows) {
        if (error) {
            return databaseError(
                res,
                error,
                "Database error"
            );
        }

        if (rows.length === 0) {
            return res.status(401).json({
                message: "Invalid email or password"
            });
        }

        const user = rows[0];

        try {
            const passwordMatch = await bcrypt.compare(
                password,
                user.password
            );

            if (!passwordMatch) {
                return res.status(401).json({
                    message: "Invalid email or password"
                });
            }

            res.json({
                message: "Login successful",
                user: {
                    id: user.id,
                    name: user.name,
                    email: user.email
                }
            });
        } catch (error) {
            console.error("Login error:", error.message);

            res.status(500).json({
                message: "Server error"
            });
        }
    });
});

// SAVE QUIZ ATTEMPT

app.post("/api/quiz-attempt", function(req, res) {
    const userId = req.body.userId;
    const category = req.body.category;
    const difficulty = req.body.difficulty || null;
    const score = req.body.score;
    const totalQuestions = req.body.totalQuestions;

    const allowedCategories = [
        "math",
        "programming",
        "ds",
        "gk"
    ];

    const allowedDifficulties = [
        "Basic",
        "Medium",
        "Advanced"
    ];

    if (
        !Number.isInteger(userId) ||
        userId <= 0 ||
        !allowedCategories.includes(category) ||
        (
            difficulty !== null &&
            !allowedDifficulties.includes(difficulty)
        ) ||
        score === undefined ||
        !Number.isInteger(score) ||
        !Number.isInteger(totalQuestions) ||
        totalQuestions <= 0 ||
        score < 0 ||
        score > totalQuestions
    ) {
        return res.status(400).json({
            message: "Invalid or missing quiz data"
        });
    }

    const sql = `
        INSERT INTO quiz_attempts
        (
            user_id,
            category,
            difficulty,
            score,
            total_questions
        )
        VALUES (?, ?, ?, ?, ?)
    `;

    queryDatabase(
        sql,
        [
            userId,
            category,
            difficulty,
            score,
            totalQuestions
        ],
        function(error) {
            if (error) {
                return databaseError(
                    res,
                    error,
                    "Unable to save quiz result"
                );
            }

            res.json({
                message: "Quiz result saved successfully"
            });
        }
    );
});

// LEADERBOARD

app.get("/api/leaderboard", function(req, res) {
    const sql = `
        SELECT
            id,
            name,
            category,
            difficulty,
            score,
            total_questions,
            ROUND(
                (score / total_questions) * 100
            ) AS percentage
        FROM (
            SELECT
                u.id,
                u.name,
                qa.category,
                qa.difficulty,
                qa.score,
                qa.total_questions,
                qa.attempted_at,
                qa.id AS attempt_id,

                ROW_NUMBER() OVER (
                    PARTITION BY
                        u.id,
                        qa.category,
                        qa.difficulty
                    ORDER BY
                        (qa.score / qa.total_questions) DESC,
                        qa.score DESC,
                        qa.attempted_at DESC,
                        qa.id DESC
                ) AS attempt_rank

            FROM users u

            INNER JOIN quiz_attempts qa
                ON u.id = qa.user_id
        ) AS ranked_attempts

        WHERE attempt_rank = 1

        ORDER BY
            percentage DESC,
            score DESC

        LIMIT 10
    `;

    queryDatabase(sql, [], function(error, rows) {
        if (error) {
            return databaseError(
                res,
                error,
                "Unable to load leaderboard"
            );
        }

        const leaderboard = rows.map(function(row) {
            return {
                id: row.id,
                name: row.name,
                category: row.category,
                difficulty: row.difficulty || "Not recorded",
                score: row.score,
                total: row.total_questions,
                percentage: Number(row.percentage)
            };
        });

        res.json(leaderboard);
    });
});

// DATABASE HEALTH CHECK

app.get("/api/health", function(req, res) {
    if (!db) {
        return res.status(503).json({
            status: "error",
            message: "Database environment variables are missing"
        });
    }

    db.query("SELECT 1", function(error) {
        if (error) {
            return res.status(503).json({
                status: "error",
                message: "Database connection unavailable"
            });
        }

        dbReady = true;

        res.json({
            status: "ok",
            database: "connected"
        });
    });
});

// START SERVER

app.listen(PORT, "0.0.0.0", function() {
    console.log("QuizNova server running on port " + PORT);

    if (!db) {
        console.error(
            "QuizNova database is not configured. Check Render Environment."
        );
    }
});
