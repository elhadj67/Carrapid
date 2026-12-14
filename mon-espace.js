/* CAR RAPID RIDE — "Mon espace" (FR : /mon-espace.html, EN : /en/mon-espace.html)
   Les donnees passent par mon_espace() et enregistrer_profil() : voir supabase-mon-espace.sql */
(function(){
  var SUPABASE_URL = "https://ubclmpicdviguubqdsfl.supabase.co";
  var SUPABASE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InViY2xtcGljZHZpZ3V1YnFkc2ZsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODUxMDIxNzEsImV4cCI6MjEwMDY3ODE3MX0.D0iTFWa9I-add6tpI-MiXgyCuep01kRVTczB2XDN-48";
  var WHATSAPP = "33767953581";
  var LIEU = "Place de l'Indépendance, Dakar-Plateau";   // garder identique au secret RDV_LIEU
  var HEURE = {'Matin':9, 'Apres-midi':14};              // heure de Dakar = UTC
  var DUREE_H = 4;

  var EN = document.documentElement.lang==='en';
  var T = EN ? {
    envoi:'Sending the code...', envoye:'Code sent to ', spam:'. Check your spam folder too.',
    emailKo:'Enter a valid email address.', codeKo:'Enter the code you received by email.',
    codeFaux:'This code is incorrect or has expired. You can request a new one.',
    attente:'Please wait a minute before requesting another code.',
    ferme:'Online accounts are not open yet. Please message us on WhatsApp.',
    erreur:'Something went wrong. Try again in a moment, or message us on WhatsApp.',
    verif:'Checking...', bonjour:'Hello', aucune:'No upcoming tour with this email address.',
    aucunePasse:'No past tour yet.', paye:'Confirmed', annule:'Cancelled', termine:'Completed',
    matin:'9 am', aprem:'2 pm', heure:'Departure', dakar:' (Dakar time)', rdv:'Meeting point', pax:'Passengers',
    montant:'Amount paid', ref:'Reference', contact:'Change or cancel on WhatsApp',
    ok:'Profile saved.', msg:'Hello, about my Car Rapid Ride booking '
  } : {
    envoi:'Envoi du code...', envoye:'Code envoyé à ', spam:'. Regardez aussi dans les spams.',
    emailKo:'Indiquez une adresse e-mail valide.', codeKo:'Indiquez le code reçu par e-mail.',
    codeFaux:'Ce code est incorrect ou a expiré. Vous pouvez en demander un autre.',
    attente:'Patientez une minute avant de redemander un code.',
    ferme:'Les espaces clients ne sont pas encore ouverts. Écrivez-nous sur WhatsApp.',
    erreur:'Une erreur est survenue. Réessayez dans un instant ou écrivez-nous sur WhatsApp.',
    verif:'Vérification...', bonjour:'Bonjour', aucune:'Aucun tour à venir avec cette adresse e-mail.',
    aucunePasse:'Aucun tour passé pour le moment.', paye:'Confirmé', annule:'Annulé', termine:'Terminé',
    matin:'9h', aprem:'14h', heure:'Départ', dakar:' (heure de Dakar)', rdv:'Rendez-vous', pax:'Passagers',
    montant:'Montant payé', ref:'Référence', contact:'Modifier ou annuler sur WhatsApp',
    ok:'Profil enregistré.', msg:'Bonjour, au sujet de ma réservation Car Rapid Ride '
  };

  // Session separee de celles de la page de reservation et de l'administration.
  var sb = window.supabase ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY,
    {auth:{storageKey:'crr-espace', detectSessionInUrl:false}}) : null;
  var email = '';

  function $(id){ return document.getElementById(id); }
  function txt(s){ return String(s==null?'':s).replace(/[&<>"']/g,function(c){
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function dire(id, t, genre){ var e=$(id); e.textContent=t||''; e.className='msg'+(t?' '+(genre||'info'):''); }
  function montrer(nom){ ['etapeEmail','etapeCode','espace'].forEach(function(v){ $(v).hidden = v!==nom; }); }
  function eur(n){ n=Number(n)||0; return EN ? '€'+n.toFixed(2) : n.toFixed(2).replace('.',',')+' €'; }
  function jour(s){ return new Date(s+'T12:00:00Z').toLocaleDateString(EN?'en-GB':'fr-FR',
    {weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}); }
  function fin(r){ var p=r.date.split('-'); return Date.UTC(+p[0],p[1]-1,+p[2],(HEURE[r.creneau]||14)+DUREE_H); }
  function nb(n,un,des){ return n+' '+(n>1?des:un); }

  async function envoyerCode(e){
    if(e) e.preventDefault();
    email=$('email').value.trim().toLowerCase();
    if(!/^\S+@\S+\.\S+$/.test(email)){ dire('msgEmail',T.emailKo,'ko'); $('email').focus(); return; }
    var b=$('btnEmail'); b.disabled=true; dire('msgEmail',T.envoi);
    var r; try{ r=await sb.auth.signInWithOtp({email:email,options:{shouldCreateUser:true}}); }catch(x){ r={error:x}; }
    b.disabled=false;
    if(r.error){
      var c=String(r.error.code||'');
      dire('msgEmail', r.error.status===429 ? T.attente :
        (c==='signup_disabled'||c==='otp_disabled'||/not allowed/i.test(r.error.message||'')) ? T.ferme : T.erreur, 'ko');
      return;
    }
    dire('msgEmail',''); montrer('etapeCode');
    dire('msgCode',T.envoye+email+T.spam); $('code').value=''; $('code').focus();
  }

  async function verifierCode(e){
    e.preventDefault();
    var code=$('code').value.replace(/\D/g,'');
    if(code.length<6){ dire('msgCode',T.codeKo,'ko'); return; }
    var b=$('btnCode'); b.disabled=true; dire('msgCode',T.verif);
    var r; try{ r=await sb.auth.verifyOtp({email:email,token:code,type:'email'}); }catch(x){ r={error:x}; }
    b.disabled=false;
    if(r.error){ dire('msgCode', r.error.status===429?T.attente:T.codeFaux,'ko'); return; }
    charger();
  }

  function carte(r, passe){
    var st = r.statut==='annule' ? 'annule' : (passe ? 'termine' : 'paye');
    var pax=[r.adultes>0?nb(r.adultes,EN?'adult':'adulte',EN?'adults':'adultes'):'',
             r.enfants>0?nb(r.enfants,EN?'child':'enfant',EN?'children':'enfants'):''].filter(Boolean).join(', ');
    var l=[[T.heure,(r.creneau==='Matin'?T.matin:T.aprem)+T.dakar]];
    if(st==='paye') l.push([T.rdv,LIEU]);
    l.push([T.pax,pax],[T.montant,eur(r.montant)],[T.ref,r.ref]);
    return '<article class="resa '+st+'"><div class="haut"><h3>'+txt(jour(r.date))+'</h3>'+
      '<span class="etiq '+st+'">'+T[st]+'</span></div><dl>'+
      l.map(function(x){ return '<div><dt>'+txt(x[0])+'</dt><dd>'+txt(x[1])+'</dd></div>'; }).join('')+'</dl>'+
      (st==='paye'?'<a class="wa" href="https://wa.me/'+WHATSAPP+'?text='+encodeURIComponent(T.msg+r.ref)+'">'+T.contact+'</a>':'')+
      '</article>';
  }

  async function charger(){
    var r; try{ r=await sb.rpc('mon_espace'); }catch(x){ r={error:x}; }
    if(r.error){
      console.error('mon_espace :', r.error.message||r.error);
      await sb.auth.signOut({scope:'local'});
      montrer('etapeEmail'); dire('msgEmail',T.erreur,'ko'); return;
    }
    var d=r.data||{}, l=d.reservations||[], p=d.profil, m=l[0]||{}, now=Date.now();
    var venir=l.filter(function(x){ return x.statut==='paye'&&fin(x)>now; }).reverse();
    var passe=l.filter(function(x){ return !(x.statut==='paye'&&fin(x)>now); });
    $('venir').innerHTML = venir.map(function(x){ return carte(x,false); }).join('')||'<p class="vide">'+T.aucune+'</p>';
    $('passe').innerHTML = passe.map(function(x){ return carte(x,true); }).join('')||'<p class="vide">'+T.aucunePasse+'</p>';
    $('pNom').value = p ? p.nom : (m.nom||'');
    $('pTel').value = p ? p.tel : (m.tel||'');
    $('pLangue').value = p ? p.langue : (EN?'en':'fr');
    $('pEmail').textContent = d.email||'';
    $('salut').textContent = T.bonjour+($('pNom').value?' '+$('pNom').value:'');
    dire('msgProfil',''); montrer('espace');
  }

  async function enregistrer(e){
    e.preventDefault();
    var b=$('btnProfil'); b.disabled=true;
    var r; try{ r=await sb.rpc('enregistrer_profil',{p_nom:$('pNom').value,p_tel:$('pTel').value,p_langue:$('pLangue').value}); }catch(x){ r={error:x}; }
    b.disabled=false;
    if(r.error){ dire('msgProfil',T.erreur,'ko'); return; }
    $('salut').textContent=T.bonjour+($('pNom').value.trim()?' '+$('pNom').value.trim():'');
    dire('msgProfil',T.ok,'ok');
  }

  async function quitter(){
    await sb.auth.signOut({scope:'local'});
    ['venir','passe'].forEach(function(i){ $(i).innerHTML=''; });
    ['pNom','pTel','email','code'].forEach(function(i){ $(i).value=''; });
    $('pEmail').textContent=''; $('salut').textContent='';
    montrer('etapeEmail');
  }

  if(!sb){ dire('msgEmail',T.erreur,'ko'); $('btnEmail').disabled=true; return; }
  $('etapeEmail').addEventListener('submit',envoyerCode);
  $('etapeCode').addEventListener('submit',verifierCode);
  $('formProfil').addEventListener('submit',enregistrer);
  $('changer').addEventListener('click',function(){ montrer('etapeEmail'); });
  $('quitter').addEventListener('click',quitter);
  sb.auth.getSession().then(function(r){ if(r.data&&r.data.session) charger(); });
})();
