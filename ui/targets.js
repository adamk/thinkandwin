'use strict';
// Keep common choices at the top of the native picker.
window.addCaptureChoices = select => {
  const group=document.createElement('optgroup');
  group.label='Other percentages';
  for(let n=1;n<100;n++){
    if(![25,50,60,75].includes(n)) group.append(new Option(n+'%',String(n)));
  }
  select.append(group);
};
for(const id of ['take','ltTake']){
  const select=document.getElementById(id);
  if(select)window.addCaptureChoices(select);
}
