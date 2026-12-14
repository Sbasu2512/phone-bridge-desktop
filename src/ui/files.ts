(() => {
  $('sendFile').onclick = async () => {
    const send = $<HTMLButtonElement>('sendFile');
    send.disabled = true;
    $('fileStatus').textContent = 'Choose a file…';
    try {
      const name = await window.files.send();
      $('fileStatus').textContent = name ? `${name} saved on your phone in Download/PhoneBridge.` : '';
    } catch (err) {
      $('fileStatus').textContent = errorText(err);
    }
    send.disabled = false;
  };
  $('receivedFolder').onclick = () => window.files.openFolder();
  window.files.onReceived(({ name, size }) => {
    $('received').prepend(el('li', `Received ${name} (${Math.ceil(size / 1024)} KB)`));
  });
})();
