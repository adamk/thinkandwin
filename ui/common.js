'use strict';
const el = id => document.getElementById(id);
const dollars = cents => (cents / 100).toLocaleString('en-US', {
  style: 'currency', currency: 'USD'
});
