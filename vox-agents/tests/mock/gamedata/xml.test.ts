import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { applyDatabaseFile } from '../../../src/gamedata/build.js';

it('applies table definitions, mixed operations and SQL in source order', () => {
  const db = new Database(':memory:');
  try {
    applyDatabaseFile(db, 'data.xml', Buffer.from(`<GameData>
      <Table name="Example">
        <Column name="ID" type="integer" primarykey="true" autoincrement="true"/>
        <Column name="Key" type="text" unique="true"/>
        <Column name="Value" type="text"/>
        <Column name="Flag" type="boolean" default="false"/>
      </Table>
      <Example>
        <Row ID="0" Key="a" Value="003" Flag="true"/>
        <Row><Key>b</Key><Value>before</Value></Row>
        <Update><Where Key="a"/><Set Value="004"/></Update>
        <Delete Key="b"/>
        <Update><Where><Key>a</Key></Where><Set><Value>005</Value></Set></Update>
        <Row Key="b" Value="new"/>
        <Replace Key="b" Value="replacement"/>
      </Example>
      <Index name="ExampleValue" table="Example"><Column name="Value"/></Index>
    </GameData>`));
    applyDatabaseFile(db, 'data.sql', Buffer.from("UPDATE Example SET Flag=1 WHERE Key='b';"));
    expect(db.prepare('SELECT Key,Value,Flag FROM Example ORDER BY Key').all()).toEqual([
      { Key: 'a', Value: '005', Flag: 1 }, { Key: 'b', Value: 'replacement', Flag: 1 }
    ]);
    expect(db.prepare("SELECT ID FROM Example WHERE Key='a'").pluck().get()).toBe(0);
  } finally { db.close(); }
});

it('supports implicit SQLite IDs, empty elements and conditional inserts', () => {
  const db = new Database(':memory:');
  try {
    applyDatabaseFile(db, 'example.xml', Buffer.from(`<GameData>
      <Table name="Example">
        <Column name="ID" type="integer" primarykey="true" autoincrement="true"/>
        <Column name="Key" type="text" unique="true"/>
      </Table>
      <Example>
        <Row Key="first"/>
        <Row ID="0" Key="zero"/>
        <InsertOrAbort Key="first"/>
        <Row><ID/><Key>last</Key></Row>
      </Example>
    </GameData>`));
    expect(db.prepare('SELECT ID,Key FROM Example ORDER BY ID').all()).toEqual([
      { ID: 0, Key: 'zero' }, { ID: 1, Key: 'first' }, { ID: 2, Key: 'last' }
    ]);
  } finally { db.close(); }
});

it('retains successful statements before a failing SQL file', () => {
  const db = new Database(':memory:');
  try {
    expect(() => applyDatabaseFile(db, 'data.sql', Buffer.from("CREATE TABLE Example(Value); INSERT INTO Example VALUES(1); INSERT INTO Missing VALUES(2); INSERT INTO Example VALUES(3)"))).toThrow();
    expect(db.prepare('SELECT Value FROM Example').pluck().all()).toEqual([1]);
  } finally { db.close(); }
});

it('retains successful operations before a failing XML row', () => {
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE Example(Value INTEGER UNIQUE)');
    expect(() => applyDatabaseFile(db, 'data.xml', Buffer.from('<GameData><Example><Row Value="1"/><Row Value="1"/><Row Value="2"/></Example></GameData>'))).toThrow();
    expect(db.prepare('SELECT Value FROM Example').pluck().all()).toEqual([1]);
  } finally { db.close(); }
});

it('keeps desktop line endings, non-ASCII whitespace, text and boolean column semantics', () => {
  const db = new Database(':memory:');
  try {
    db.exec("CREATE TABLE Example(Text TEXT, Flag BOOLEAN, Legacy BOOL, LegacyDefault BOOL DEFAULT 'false', Count INTEGER, Missing TEXT)");
    applyDatabaseFile(db, 'example.xml', Buffer.from('<GameData>\r\n<Example><Row\r\n Flag="true" Legacy="false" Count="True" Missing="NULL"><Text>\r\n  \u3000A &amp; B\r\nC\nD\u3000  \r\n</Text></Row></Example></GameData>'));
    expect(db.prepare('SELECT * FROM Example').get()).toEqual({
      Text: '\u3000A & B\r\nC\nD\u3000', Flag: 1, Legacy: 0, LegacyDefault: 'false', Count: 1, Missing: null,
    });
  } finally { db.close(); }
});

it('deletes only orphan rows referencing the selected parent column', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys = OFF');
    db.exec('CREATE TABLE Parent(Type TEXT UNIQUE); CREATE TABLE Related(ParentType TEXT REFERENCES Parent(Type)); INSERT INTO Parent VALUES (\'kept\')');
    applyDatabaseFile(db, 'example.xml', Buffer.from('<GameData><Related><Row ParentType="deleted"/><Row ParentType="kept"/><Row/></Related><DeleteMissingReferences table="Parent" column="Type"/></GameData>'));
    expect(db.prepare('SELECT ParentType FROM Related ORDER BY rowid').pluck().all()).toEqual(['kept', null]);
  } finally { db.close(); }
});
