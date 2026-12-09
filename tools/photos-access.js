// --test script: ask for photo library access (the system dialog, once per app) and report it.
(async () => {
  const s = await ThreeRT.os.photos.requestAccess();
  console.log("photos access: " + s);
  __native.sys.exit(0);
})();
