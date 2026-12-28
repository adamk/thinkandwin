'use strict';
(() => {
  const input=el('armPhrase'),button=el('armButton'),status=el('armStatus');
  const invoke=(name,args)=>window.__TAURI__.core.invoke(name,args);
  const et=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York'});
  let key,suffix,token,day,busy=false,generation=0;
  const revoke=value=>invoke('disarm_entries',{token:value}).catch(()=>{});
  function draw(){
    input.hidden=!!token;
    input.disabled=busy;
    button.disabled=busy||!key||(!token&&input.value!=='SEND '+suffix);
    button.textContent=token?'Lock entries':'Arm live entries';
    status.textContent=token?'Live entries armed · •••• '+suffix:
      busy?'Verifying account…':key?'Type SEND '+suffix+' once for this Live session.':'Refresh Live to verify your account.';
  }
  function lock(){
    generation++;
    if(token)revoke(token);
    token=null;busy=false;input.value='';
    window.invalidateReview?.();
    draw();
  }
  function current(){
    if(token&&day!==et.format(new Date()))lock();
    return token;
  }
  input.oninput=draw;
  button.onclick=async()=>{
    if(el('portfolio').hidden||busy)return;
    if(token)return lock();
    if(!key||input.value!=='SEND '+suffix)return;
    const request=++generation,confirmation=input.value;
    busy=true;input.value='';draw();
    try{
      const value=await invoke('arm_entries',{accountKey:key,confirmation});
      if(request!==generation||el('portfolio').hidden)return revoke(value);
      token=value;day=et.format(new Date());busy=false;draw();
    }catch{
      if(request!==generation)return;
      busy=false;draw();status.textContent+=' Unable to arm. Check sign-in and refresh.';
    }
  };
  window.entryArm={current,lock,bind(account,id){
    if(key!==account||suffix!==id){
      key=account;suffix=id;lock();
    }else current();
  }};
  setInterval(current,30000);
  draw();
})();
