// ----------------------------------------------------------------------------
// SaveKey / AtariVox EEPROM: a 24LC256 (32K) on the second joystick port's
// I2C lines (SWCHA bit 3 SCL, bit 2 SDA). A cartridge has one when header
// byte 58 has bit 1 set.
//
// A port of the a7800 emulator fork's model (savekey.cpp): device select
// $A0/$A1, two address bytes, 64-byte page writes that wrap inside their
// page, sequential reads through the whole array, ACK polling always ready
// (no 5 ms write cycle).
//
// The pins are what the RIOT drives (Memory.js calls Pins on writes to SWCHA
// and CTLSWA: an output bit drives its line, an input bit lets it float
// high); Read gives SWCHA's low nibble with SDA pulled low by the EEPROM.
// The contents live in the browser's localStorage (one SaveKey for every
// cart, as a real one plugged into the console), written after each write
// to the EEPROM ends.
// ----------------------------------------------------------------------------

var SIZE = 0x8000;
var PAGE = 64;
var STORE = "js7800.savekey";

var ST_IDLE = 0, ST_DEVSEL = 1, ST_ADDRH = 2, ST_ADDRL = 3, ST_WRITE = 4, ST_READ = 5;

var mem = new Uint8Array(SIZE);
var scl = 1, sda = 1, sdar = 1;
var state = ST_IDLE, bit = 0, acking = 0, sending = 0, shift = 0, addr = 0;
var dirty = false;
var loaded = false;

function storage() {
  try { return (typeof window !== "undefined" && window.localStorage) ? window.localStorage : null; }
  catch (e) { return null; }
}

function load() {
  loaded = true;
  mem.fill(0xFF);
  var ls = storage();
  if (!ls) return;
  try {
    var s = ls.getItem(STORE);
    if (!s) return;
    var bin = atob(s);
    for (var i = 0; i < bin.length && i < SIZE; i++) mem[i] = bin.charCodeAt(i);
  } catch (e) {
    console.error("SaveKey: couldn't read the saved contents", e);
  }
}

function flush() {
  if (!dirty) return;
  dirty = false;
  var ls = storage();
  if (!ls) return;
  try {
    var bin = "";
    for (var i = 0; i < SIZE; i += 0x1000) {
      bin += String.fromCharCode.apply(null, mem.subarray(i, i + 0x1000));
    }
    ls.setItem(STORE, btoa(bin));
  } catch (e) {
    console.error("SaveKey: couldn't keep the contents", e);
  }
}

function reset() {
  if (!loaded) load();
  scl = sda = sdar = 1;
  state = ST_IDLE;
  bit = acking = sending = 0;
}

// SWCHA's low nibble (port 2) as read: the driven pins, SDA low if the
// EEPROM pulls it low
function read(pins) {
  return sdar ? pins : (pins & ~0x04);
}

function pinsWrite(pins) {
  var c = (pins >> 3) & 1;
  var d = (pins >> 2) & 1;

  if (d !== sda && scl && c) {
    sda = d;
    if (!d) {           // start (or repeated start)
      state = ST_DEVSEL;
      bit = acking = sending = 0;
      sdar = 1;
    } else {            // stop
      state = ST_IDLE;
      acking = sending = 0;
      sdar = 1;
      flush();
    }
  }
  sda = d;

  if (c !== scl) {
    scl = c;
    if (c) sclRise(); else sclFall();
  }
}

function sclRise() {
  if (state === ST_IDLE) return;
  if (sending) {
    if (bit === 9) {
      // the master's ACK (low) asks for another byte; NACK ends the read
      addr = (addr + 1) & (SIZE - 1);
      if (!sda) {
        shift = mem[addr];
        bit = 0;
      } else {
        sending = 0;
        state = ST_IDLE;
      }
    }
    return;
  }
  if (!acking && bit < 8) {
    shift = ((shift << 1) | sda) & 0xFF;
    bit++;
  }
}

function sclFall() {
  if (state === ST_IDLE) return;
  if (sending) {
    if (bit < 8) {
      sdar = (shift >> (7 - bit)) & 1;
      bit++;
    } else if (bit === 8) {
      sdar = 1;         // let go for the master's ACK
      bit = 9;
    }
    return;
  }
  if (acking) {         // the ACK clock is over
    acking = 0;
    sdar = 1;
    bit = 0;
    if (state === ST_READ) {
      sending = 1;
      shift = mem[addr];
      sdar = (shift >> 7) & 1;
      bit = 1;
    }
    return;
  }
  if (bit === 8) byteIn(shift);
}

function byteIn(b) {
  var ack = true;
  switch (state) {
    case ST_DEVSEL:
      if ((b & 0xFE) === 0xA0) state = (b & 1) ? ST_READ : ST_ADDRH;
      else ack = false;
      break;
    case ST_ADDRH:
      addr = (b & 0x7F) << 8;
      state = ST_ADDRL;
      break;
    case ST_ADDRL:
      addr |= b;
      state = ST_WRITE;
      break;
    case ST_WRITE:
      mem[addr] = b;
      dirty = true;
      addr = (addr & ~(PAGE - 1)) | ((addr + 1) & (PAGE - 1));
      break;
  }
  if (ack) {
    sdar = 0;
    acking = 1;
  } else {
    state = ST_IDLE;
    sdar = 1;
    bit = 0;
  }
}

export {
  reset as Reset,
  read as Read,
  pinsWrite as Pins,
  flush as Flush,
  mem as Memory
}
