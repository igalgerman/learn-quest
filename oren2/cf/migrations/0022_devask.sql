-- Connecting a new device with the parent's approval (cf/tools/devask_part.js): famask = the requests (a short number, five minutes, one answer),
-- famadm = which connected devices are a parent's (only they answer and disconnect; ep = their push address), famgeo = countries a device was seen in.
-- The worker also creates the tables.
CREATE TABLE IF NOT EXISTS famask(id TEXT PRIMARY KEY, k TEXT, num INTEGER, kind TEXT, cc TEXT, who TEXT, at INTEGER, st TEXT, dev TEXT, pushed INTEGER);
CREATE TABLE IF NOT EXISTS famadm(dev TEXT PRIMARY KEY, at INTEGER, ep TEXT);
CREATE TABLE IF NOT EXISTS famgeo(dev TEXT, cc TEXT, at INTEGER, PRIMARY KEY(dev,cc));
