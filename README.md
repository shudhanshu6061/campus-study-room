# Campus Study Room
A local college chat demo with two independent conversations, DAA and Placement Prep.

## Run on Windows
Install Node.js 24 LTS, extract the entire ZIP into a writable folder, and double-click start.bat. Keep the terminal open. Open http://127.0.0.1:3000 in a normal window and an InPrivate or Incognito window. Enter a different display name in each. No npm install, cloud account or database setup is needed. Ctrl+C stops the server.

## Faculty demo
1. Join DAA as Aman and Riya. Send a question as Aman and watch Riya receive it.
2. Switch Riya to Placement Prep. Send a second question from Aman. Riya's current room stays quiet.
3. Return Riya to DAA, refresh, and show the saved messages. Restart the server from the same folder to demonstrate persistence.

## How it works
public/app.js opens an EventSource connection for the selected room. On Send, it posts the author's name and message to server.js. The server validates the input, inserts it into SQLite, then pushes a chat event to each connection in that room. Joining or reconnecting starts with the latest 100 messages in order. Switching rooms closes the old connection. sessionStorage remembers the display name and room across refreshes in a tab. Messages are stored in chat.sqlite beside the server.

## Viva practice with Claude
Open the extracted project in Claude Code, or attach server.js and public/app.js in Claude. Ask: “Trace a message from the Send button to the other browser using the actual functions in my files. Then quiz me one question at a time about room isolation, SQLite, reconnects and the difference between Server-Sent Events and WebSockets.”

## Scope
For a single-laptop demonstration. The server listens on loopback. Names are self-selected and rooms are open to each local participant. The app uses plain HTTP for sending and Server-Sent Events for receiving. Each connection receives an initial snapshot and then incremental updates.
