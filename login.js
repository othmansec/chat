// login.js - handles login page actions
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

const googleBtn = document.getElementById('googleLoginBtn');
const emailBtn = document.getElementById('emailLoginBtn');
const signupBtn = document.getElementById('emailSignupBtn');
const loginEmail = document.getElementById('loginEmail');
const loginPassword = document.getElementById('loginPassword');
const loginError = document.getElementById('loginError');

const googleProvider = new firebase.auth.GoogleAuthProvider();

function showError(msg){ loginError.textContent = msg; }

auth.onAuthStateChanged(user => {
  if(user){
    // redirect to main page on success
    console.log('login.js: auth state changed - user signed in', user.uid);
    window.location.href = 'index.html';
  }
});

const loginSpinner = document.getElementById('loginSpinner');
function setLoading(yes){
  if(loginSpinner) loginSpinner.style.display = yes ? 'block' : 'none';
  googleBtn.disabled = yes; emailBtn.disabled = yes; signupBtn.disabled = yes;
}

// finish any redirect sign-in (if the browser redirected back)
auth.getRedirectResult().then(result => {
  if(result && result.user){ window.location.href = 'index.html'; }
}).catch(err => { console.warn('Redirect result error', err); });

googleBtn.addEventListener('click', async ()=>{
  loginError.textContent = '';
  setLoading(true);
  try{ await auth.signInWithPopup(googleProvider); }
  catch(e){
    console.warn('Google popup failed', e);
    try{ await auth.signInWithRedirect(googleProvider); }
    catch(err){ console.error('Redirect failed', err); showError(err.message || err); }
  } finally { setLoading(false); }
});

emailBtn.addEventListener('click', async ()=>{
  loginError.textContent = '';
  const email = loginEmail.value.trim(); const pw = loginPassword.value;
  if(!email || !pw) return showError('Email and password required');
  setLoading(true);
  try{ await auth.signInWithEmailAndPassword(email, pw); }
  catch(e){ console.error('Sign in failed', e); showError(e.message); }
  finally{ setLoading(false); }
});

signupBtn.addEventListener('click', async ()=>{
  loginError.textContent = '';
  const email = loginEmail.value.trim(); const pw = loginPassword.value;
  if(!email || !pw) return showError('Email and password required');
  setLoading(true);
  try{ await auth.createUserWithEmailAndPassword(email, pw); }
  catch(e){ console.error('Sign up failed', e); showError(e.message); }
  finally{ setLoading(false); }
});

// Helpful debug log for the login page
console.log('login.js loaded, firebase auth ready');
