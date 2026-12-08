/* A keyboard-accessible in-app form. Electron does not implement window.prompt(). */
function browserForm({title,fields,submit='Сохранить'}) {
  return new Promise(resolve=>{
    const dialog=document.createElement('dialog');dialog.className='mrx-dialog';
    const form=document.createElement('form');const heading=document.createElement('h2');heading.textContent=title;form.append(heading);
    const inputs=new Map();
    for(const field of fields){const label=document.createElement('label');label.textContent=field.label;const input=document.createElement('input');input.name=field.name;input.type=field.type||'text';input.placeholder=field.placeholder||'';input.value=field.value||'';input.required=!!field.required;input.autocomplete=field.type==='password'?'new-password':'off';label.append(input);form.append(label);inputs.set(field.name,input);}
    const actions=document.createElement('div');actions.className='dialog-actions';const cancel=document.createElement('button');cancel.type='button';cancel.textContent='Отмена';cancel.onclick=()=>dialog.close();const save=document.createElement('button');save.type='submit';save.textContent=submit;actions.append(cancel,save);form.append(actions);dialog.append(form);document.body.append(dialog);
    let value=null;form.onsubmit=event=>{event.preventDefault();value=Object.fromEntries([...inputs].map(([name,input])=>[name,input.value]));dialog.close();};
    dialog.addEventListener('close',()=>{for(const input of inputs.values())input.value='';dialog.remove();resolve(value);},{once:true});dialog.showModal();inputs.values().next().value?.focus();
  });
}
