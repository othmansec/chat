/*
  script.js - Vanilla WebRTC + Firebase signaling for random & code-based video chat
  Sections:
    1) Firebase setup & auth
    2) UI bindings & media init
    3) Random matchmaking (waitingUsers)
    4) Direct code-based calls
    5) WebRTC setup and signaling via Firestore
    6) DataChannel chat
    7) Controls, cleanup, error handling

  NOTE: Firebase config placeholders below. Replace with your project's config.
*/

// -----------------------
// 1) Firebase Setup
// -----------------------
const firebaseConfig = {
  apiKey: "AIzaSyDUQOWpbhz6dvqG4yj0_IqtUpIwDXo_nqs",
  authDomain: "videochat-70fba.firebaseapp.com",
  projectId: "videochat-70fba",
  storageBucket: "videochat-70fba.firebasestorage.app",
  messagingSenderId: "981972211347",
  appId: "1:981972211347:web:f0ebba942341eb7d45df66"
};

firebase.initializeApp(firebaseConfig);
const auth = firebase.auth();
const db = firebase.firestore();

// Collections
const waitingCol = db.collection('waitingUsers');
const callsCol = db.collection('calls');

// Google provider for login
const googleProvider = new firebase.auth.GoogleAuthProvider();

// Config
const ICE_CONFIG = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };

// App state
let localStream = null;
let pc = null;
let dataChannel = null;
let currentCallId = null;
let localUid = null;
let userPrefs = { gender: 'any' };
let waitingDocRef = null;
let iceUnsub = null;
let callUnsub = null;
let isMuted = false;
let camOff = false;
let waitingUnsub = null; // track waiting snapshot unsubscribe
let callInviteUnsub = null;

// UI elements
const localVideo = document.getElementById('localVideo');
const remoteVideo = document.getElementById('remoteVideo');
const startRandomBtn = document.getElementById('startRandom');
const nextBtn = document.getElementById('nextBtn');
const stopBtn = document.getElementById('stopBtn');
const createCodeBtn = document.getElementById('createCode'); // may be null after UI change
const joinCodeBtn = document.getElementById('joinCode');
const codeInput = document.getElementById('codeInput');
const shareCode = document.getElementById('shareCode');
const chatForm = document.getElementById('chatForm');
const chatInput = document.getElementById('chatInput');
const chatLog = document.getElementById('chatLog');
const spinner = document.getElementById('spinner');
const themeToggle = document.getElementById('themeToggle');
const genderSelect = document.getElementById('genderSelect');
const saveProfile = document.getElementById('saveProfile');
const googleLogin = document.getElementById('googleLogin');
const userDisplay = document.getElementById('userDisplay');
const uidDisplay = document.getElementById('uidDisplay');
const muteBtn = document.getElementById('muteBtn');
const camBtn = document.getElementById('camBtn');
const copyCodeBtn = document.getElementById('copyCode');
const statusBadge = document.getElementById('statusBadge');
const emailInput = document.getElementById('emailInput');
const passwordInput = document.getElementById('passwordInput');
const emailSignUpBtn = document.getElementById('emailSignUpBtn');
const emailSignInBtn = document.getElementById('emailSignInBtn');
const authError = document.getElementById('authError');
const authSignOutBtn = document.getElementById('authSignOutBtn');

// Helpers
function logChat(message, from = 'system'){
  const el = document.createElement('div');
  el.className = 'chat-msg';
  el.textContent = `${from}: ${message}`;
  chatLog.appendChild(el);
  chatLog.scrollTop = chatLog.scrollHeight;
}

function showSpinner(show){ spinner.classList.toggle('hidden', !show); }

// top status area for quick feedback
let topStatus = null;
function setTopStatus(msg, err=false){
  // mirror into #debugStatus if present
  const dbg = document.getElementById('debugStatus');
  if(dbg){ dbg.style.display = msg ? 'block' : 'none'; dbg.style.background = err ? 'rgba(255,80,80,0.9)' : 'rgba(0,0,0,0.35)'; dbg.textContent = msg || ''; }
  if(!topStatus){ topStatus = document.createElement('div'); topStatus.style.position='fixed'; topStatus.style.left='12px'; topStatus.style.top='72px'; topStatus.style.zIndex=9999; topStatus.style.padding='8px 12px'; topStatus.style.borderRadius='8px'; topStatus.style.background= err? 'rgba(255,80,80,0.9)' : 'rgba(0,0,0,0.5)'; topStatus.style.color='#fff'; document.body.appendChild(topStatus); }
  topStatus.textContent = msg;
  if(!msg) { try{ topStatus.remove(); topStatus = null; }catch(e){} }
}

// -----------------------
// 2) Authentication & Profile
// -----------------------
auth.onAuthStateChanged(async user => {
  if(user){
    setTopStatus('Authenticated: ' + user.uid);
    localUid = user.uid;
    localStorage.setItem('uid', localUid);
    // display user info
    userDisplay.textContent = user.displayName || 'Anonymous';
    uidDisplay.textContent = `ID: ${localUid}`;
    statusBadge.textContent = 'Online'; statusBadge.className = 'badge bg-success';
    // persist basic user doc so others can find this uid as a code
    await db.collection('users').doc(localUid).set({ uid: localUid, displayName: user.displayName || null, email: user.email || null, lastSeen: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true });
    // hide login UI (show sign-out only)
    if(googleLogin) googleLogin.style.display = 'none';
    if(emailInput) emailInput.style.display = 'none';
    if(passwordInput) passwordInput.style.display = 'none';
    if(emailSignUpBtn) emailSignUpBtn.style.display = 'none';
    if(emailSignInBtn) emailSignInBtn.style.display = 'none';
    if(authError) authError.style.display = 'none';
    if(authSignOutBtn) authSignOutBtn.style.display = 'inline-block';
    // show user's code (use full uid as canonical code)
    shareCode.textContent = `Your code: ${localUid}`;
    shareCode.dataset.code = localUid;
    // listen for incoming direct calls targeted to this uid
    if(callInviteUnsub) callInviteUnsub();
    callInviteUnsub = callsCol.where('target','==', localUid).onSnapshot(snapshot => {
      snapshot.docChanges().forEach(async change => {
        if(change.type !== 'added') return;
        const data = change.doc.data();
        const callId = change.doc.id;
        // if this call was created by someone else and we are not yet participant, join and answer
        if(data.caller !== localUid && !(data.participants || []).includes(localUid)){
          try{
            await callsCol.doc(callId).update({ participants: firebase.firestore.FieldValue.arrayUnion(localUid) });
            logChat('Incoming call from ' + (data.caller || 'unknown'), 'system');
            await startCallAsCallee(callId);
          }catch(e){ console.error('Failed to join incoming call', e); }
        }
      });
    });
    // load profile if exists
    const doc = await db.collection('users').doc(localUid).get();
    if(doc.exists){
      const d = doc.data();
      if(d.gender) { userPrefs.gender = d.gender; genderSelect.value = d.gender; }
    }
    console.log('Signed in as', localUid);
    setTopStatus('Requesting camera/microphone...');
    await initMedia();
    setTopStatus('Camera preview active');
  } else {
    // If user is not signed in, redirect to the login page so they can sign in there.
    setTopStatus('Not signed in — redirecting to login...', true);
    try{
      const path = window.location.pathname.split('/').pop();
      if(path !== 'login.html') window.location.href = 'login.html';
    }catch(e){ console.error('Redirect to login failed', e); }
  }
});

// Note: Google and email sign-in are handled on `login.html` via `login.js`.
// The main app page assumes the user has already signed in and will show sign-out.

saveProfile.addEventListener('click', async ()=>{
  userPrefs.gender = genderSelect.value;
  if(!localUid) return alert('Not signed in yet');
  await db.collection('users').doc(localUid).set({ gender: userPrefs.gender }, { merge: true });
  logChat('Profile saved', 'you');
});

// Email/password sign up & sign in
authSignOutBtn && authSignOutBtn.addEventListener('click', async ()=>{
  try{ await auth.signOut(); statusBadge.textContent='Offline'; statusBadge.className='badge bg-secondary'; userDisplay.textContent='Not signed'; uidDisplay.textContent=''; window.location.href = 'landing.html'; }catch(e){ console.error('Sign out failed', e); }
});

// -----------------------
// 3) UI Init & Media
// -----------------------
async function initMedia(){
  try{
    localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    localVideo.srcObject = localStream;
    // ensure local preview plays in browser even before connection
    try{ localVideo.muted = true; await localVideo.play(); }catch(e){ console.warn('localVideo play failed', e); }
    // default unmuted
    isMuted = false; camOff = false;
    muteBtn.textContent = 'Mute'; camBtn.textContent = 'Camera Off';
  }catch(err){
    console.error('Media error', err);
    alert('Camera/microphone access required.');
  }
}

// Request media as soon as the page loads so the preview is visible even before sign-in
window.addEventListener('load', ()=>{
  // don't block if permission denied — silently continue
  initMedia().catch(e => { console.warn('initMedia on load failed', e); setTopStatus('Media init failed: ' + (e.message||e), true); });
});

// Theme
themeToggle.addEventListener('change', () => {
  document.getElementById('app').classList.toggle('theme-light', themeToggle.checked);
});

// -----------------------
// 4) Random Matchmaking
// -----------------------
startRandomBtn.addEventListener('click', async ()=>{
  if(!localUid) return alert('Auth pending...');
  startRandomBtn.disabled = true; showSpinner(true);
  // add to waitingUsers (ensure unique entry for this user)
  try{
    // delete existing waiting docs for this uid (simple cleanup)
    const q = await waitingCol.where('uid','==',localUid).get();
    q.forEach(d => d.ref.delete());
    waitingDocRef = await waitingCol.add({ uid: localUid, preferences: userPrefs, timestamp: firebase.firestore.FieldValue.serverTimestamp() });
  }catch(e){ console.error('Queue add failed', e); }
  logChat('Added to random queue', 'system');

  // listen for others joining and try to match
  if(waitingUnsub) waitingUnsub();
  waitingUnsub = waitingCol.onSnapshot(snapshot => {
    // simple matching: find first other user that matches preferences
    if(!waitingDocRef) return;
    snapshot.docChanges().forEach(async change => {
      // only consider adds
      if(change.type !== 'added') return;
      const data = change.doc.data();
      if(data.uid === localUid) return;
      // basic preference check: if either 'any' or different
      const otherGender = data.preferences?.gender || 'any';
      const mine = userPrefs.gender || 'any';
      const compatible = (mine === 'any' || otherGender === 'any') || (mine !== otherGender);
      if(compatible){
        // create call doc and remove both from waiting
        try{
          const callRef = await callsCol.add({ participants: [localUid, data.uid], createdAt: firebase.firestore.FieldValue.serverTimestamp(), caller: localUid });
          currentCallId = callRef.id;
          // remove waiting docs
          await waitingCol.doc(change.doc.id).delete();
          if(waitingDocRef) { await waitingDocRef.delete(); waitingDocRef = null; }
          logChat('Matched! Starting call ' + shortCode(currentCallId), 'system');
          startCallAsCaller(callRef.id);
        }catch(e){ console.error('Match setup failed', e); }
      }
    });
  });
});

// Direct connect by user UID (share your UID as the code)
joinCodeBtn.addEventListener('click', async ()=>{
  const code = codeInput.value.trim();
  if(!code) return alert('Enter code (user id)');
  // look up user by exact uid or by prefix
  let targetUid = null;
  try{
    const usersSnap = await db.collection('users').get();
    usersSnap.forEach(d => {
      if(d.id === code || d.id.startsWith(code)) targetUid = d.id;
    });
  }catch(e){ console.error('User lookup failed', e); }
  if(!targetUid) return alert('User code not found');
  if(targetUid === localUid) return alert('Cannot connect to yourself');
  // create call targeted at that user and start as caller
  try{
    const callRef = await callsCol.add({ creator: localUid, participants: [localUid], target: targetUid, createdAt: firebase.firestore.FieldValue.serverTimestamp(), caller: localUid });
    currentCallId = callRef.id;
    shareCode.textContent = `Your code: ${localUid}`;
    shareCode.dataset.code = localUid;
    logChat('Calling user ' + targetUid, 'system');
    await startCallAsCaller(callRef.id);
  }catch(e){ console.error('Direct call failed', e); alert('Call failed'); }
});

copyCodeBtn.addEventListener('click', async ()=>{
  const code = shareCode.dataset.code;
  if(!code) return alert('No code to copy');
  try{ await navigator.clipboard.writeText(code); alert('Code copied'); }catch(e){ alert('Copy failed'); }
});

function shortCode(id){ return id.replace(/-/g,'').slice(0,6); }

// -----------------------
// 6) WebRTC Signaling via Firestore
// -----------------------
async function startCallAsCaller(callId){
  currentCallId = callId;
  pc = new RTCPeerConnection(ICE_CONFIG);
  // add local tracks
  localStream.getTracks().forEach(t => pc.addTrack(t, localStream));

  // create data channel
  dataChannel = pc.createDataChannel('chat');
  setupDataChannel();
  pc.ontrack = e => { attachRemoteStream(e.streams[0] || new MediaStream([e.track])); };
  pc.onconnectionstatechange = () => {
    if(pc.connectionState === 'connected'){ statusBadge.textContent = 'In Call'; statusBadge.className='badge bg-success'; }
    if(pc.connectionState === 'disconnected' || pc.connectionState === 'failed'){ statusBadge.textContent='Disconnected'; statusBadge.className='badge bg-danger'; }
  };
  pc.onicecandidate = async e => {
    if(!e.candidate) return;
    const c = e.candidate.toJSON();
    await callsCol.doc(callId).collection('iceCandidates').add({ from: localUid, candidate: c });
  };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await callsCol.doc(callId).set({ offer: offer.toJSON(), caller: localUid }, { merge: true });

  // listen for answer
  callUnsub = callsCol.doc(callId).onSnapshot(async snap => {
    const data = snap.data();
    if(!data) return;
    if(data.answer && !pc.currentRemoteDescription){
      const ans = new RTCSessionDescription(data.answer);
      await pc.setRemoteDescription(ans);
    }
  });

  // listen for remote ICE
  iceUnsub = callsCol.doc(callId).collection('iceCandidates').onSnapshot(snapshot => {
    snapshot.docChanges().forEach(async change => {
      if(change.type !== 'added') return;
      const d = change.doc.data();
      if(d.from === localUid) return;
      try{ await pc.addIceCandidate(new RTCIceCandidate(d.candidate)); }catch(e){ console.warn('ICE add failed', e); }
    });
  });

  nextBtn.disabled = false; stopBtn.disabled = false; showSpinner(false);
}

async function startCallAsCallee(callId){
  currentCallId = callId;
  pc = new RTCPeerConnection(ICE_CONFIG);
  localStream.getTracks().forEach(t => pc.addTrack(t, localStream));

  pc.ondatachannel = e => { dataChannel = e.channel; setupDataChannel(); };
  pc.ontrack = e => { attachRemoteStream(e.streams[0] || new MediaStream([e.track])); };
  pc.onconnectionstatechange = () => {
    if(pc.connectionState === 'connected'){ statusBadge.textContent = 'In Call'; statusBadge.className='badge bg-success'; }
    if(pc.connectionState === 'disconnected' || pc.connectionState === 'failed'){ statusBadge.textContent='Disconnected'; statusBadge.className='badge bg-danger'; }
  };
  pc.onicecandidate = async e => {
    if(!e.candidate) return;
    const c = e.candidate.toJSON();
    await callsCol.doc(callId).collection('iceCandidates').add({ from: localUid, candidate: c });
  };

  // read offer
  const doc = await callsCol.doc(callId).get();
  const data = doc.data();
  if(!data || !data.offer) throw new Error('Offer not found');
  await pc.setRemoteDescription(new RTCSessionDescription(data.offer));

  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  await callsCol.doc(callId).update({ answer: answer.toJSON(), callee: localUid });

  // listen for ICE
  iceUnsub = callsCol.doc(callId).collection('iceCandidates').onSnapshot(snapshot => {
    snapshot.docChanges().forEach(async change => {
      if(change.type !== 'added') return;
      const d = change.doc.data();
      if(d.from === localUid) return;
      try{ await pc.addIceCandidate(new RTCIceCandidate(d.candidate)); }catch(e){ console.warn('ICE add failed', e); }
    });
  });

  nextBtn.disabled = false; stopBtn.disabled = false; showSpinner(false);
}

function setupDataChannel(){
  if(!dataChannel) return;
  dataChannel.onopen = () => logChat('Data channel open', 'system');
  dataChannel.onmessage = e => {
    try{ const msg = JSON.parse(e.data); if(msg.type === 'message') logChat(msg.text, 'peer'); }
    catch(err){ console.log('raw msg', e.data); }
  };
  dataChannel.onclose = () => logChat('Data channel closed', 'system');
}

// -----------------------
// Swipe / Slide-to-next
// -----------------------
let touchStartX = 0;
let touchCurrentX = 0;
let isTouching = false;

function resetRemoteClasses(){
  remoteVideo.classList.remove('slide-out-left','slide-out-right','slide-in');
}

function animateNext(direction='left'){
  // direction: 'left' means swipe left to go next
  resetRemoteClasses();
  remoteVideo.classList.add(direction === 'left' ? 'slide-out-left' : 'slide-out-right');
  setTimeout(()=>{
    // cleanup then simulate clicking next
    resetRemoteClasses();
    if(nextBtn && !nextBtn.disabled) nextBtn.click();
  }, 320);
}

function onTouchStart(e){
  isTouching = true;
  touchStartX = (e.touches ? e.touches[0].clientX : e.clientX);
}
function onTouchMove(e){
  if(!isTouching) return;
  touchCurrentX = (e.touches ? e.touches[0].clientX : e.clientX);
  const diff = touchCurrentX - touchStartX;
  // small visual feedback
  remoteVideo.style.transform = `translateX(${diff * 0.2}px)`;
}
function onTouchEnd(e){
  isTouching = false;
  const diff = touchCurrentX - touchStartX;
  remoteVideo.style.transform = '';
  if(Math.abs(diff) > 80){
    // left swipe if negative
    animateNext(diff < 0 ? 'left' : 'right');
  }
  touchStartX = touchCurrentX = 0;
}

// attach listeners for touch and mouse drag
remoteVideo.addEventListener('touchstart', onTouchStart);
remoteVideo.addEventListener('touchmove', onTouchMove);
remoteVideo.addEventListener('touchend', onTouchEnd);
remoteVideo.addEventListener('mousedown', onTouchStart);
window.addEventListener('mousemove', onTouchMove);
window.addEventListener('mouseup', onTouchEnd);


// -----------------------
// 7) Chat send / Next / Stop
// -----------------------
chatForm.addEventListener('submit', e => {
  e.preventDefault(); const text = chatInput.value.trim(); if(!text) return;
  if(dataChannel && dataChannel.readyState === 'open') dataChannel.send(JSON.stringify({ type: 'message', text }));
  logChat(text, 'you'); chatInput.value = '';
});

nextBtn.addEventListener('click', async ()=>{
  // close existing, and re-queue
  cleanupCall();
  // re-add to queue
  startRandomBtn.disabled = false;
  startRandomBtn.click();
});

stopBtn.addEventListener('click', async ()=>{ await stopSession(); });

// mute / camera toggles
muteBtn.addEventListener('click', ()=>{
  if(!localStream) return;
  isMuted = !isMuted;
  localStream.getAudioTracks().forEach(t => t.enabled = !isMuted);
  muteBtn.textContent = isMuted ? 'Unmute' : 'Mute';
});

camBtn.addEventListener('click', ()=>{
  if(!localStream) return;
  camOff = !camOff;
  localStream.getVideoTracks().forEach(t => t.enabled = !camOff);
  camBtn.textContent = camOff ? 'Camera On' : 'Camera Off';
});

async function stopSession(){
  cleanupCall();
  if(currentCallId){
    try{ await callsCol.doc(currentCallId).delete(); }catch(e){/* ignore */}
    currentCallId = null;
  }
  startRandomBtn.disabled = false; nextBtn.disabled = true; stopBtn.disabled = true;
}

function cleanupCall(){
  if(pc){ try{ pc.close(); }catch(e){} pc = null; }
  if(dataChannel){ try{ dataChannel.close(); }catch(e){} dataChannel = null; }
  if(iceUnsub) { iceUnsub(); iceUnsub = null; }
  if(callUnsub) { callUnsub(); callUnsub = null; }
  if(remoteVideo && remoteVideo.srcObject){
    try{ remoteVideo.srcObject.getTracks().forEach(t=>t.stop()); }catch(e){}
    remoteVideo.srcObject = null;
  }
}

function attachRemoteStream(stream){
  try{
    remoteVideo.srcObject = stream;
    remoteVideo.play().catch(e=>console.warn('remote play failed', e));
  }catch(e){ console.warn('attachRemoteStream failed', e); }
}

// -----------------------
// 8) Error handling
// -----------------------
if(window === window.top){
  window.addEventListener('unload', async ()=>{
    try{ if(waitingDocRef) await waitingDocRef.delete(); }catch(e){}
    try{ if(currentCallId) await callsCol.doc(currentCallId).delete(); }catch(e){}
  });
}

// -----------------------
// 9) Utility & watchers
// -----------------------
function watchCall(callId){
  // watch for participant join -> start caller side
  if(callUnsub) callUnsub();
  callUnsub = callsCol.doc(callId).onSnapshot(async snap => {
    const data = snap.data();
    if(!data) return;
    const participants = data.participants || [];
    // If someone joined and we are the creator, start the caller flow (create offer)
    if(participants.length >= 2 && data.participants.includes(localUid) && data.participants[0] === localUid && !pc){
      // creator is first participant
      await startCallAsCaller(callId);
    }
    // If we're joining and there is an offer and we're not in a PC yet, act as callee
    if(data.offer && !pc && (!data.participants || !data.participants.includes(localUid))){
      // this branch is unlikely; prefer direct join flow instead
    }
  });
}

// expose for debugging
window._app = { auth, db, startCallAsCaller, startCallAsCallee };

// mark first todo completed
// (Using the manage_todo_list tool would be required for formal status update.)
